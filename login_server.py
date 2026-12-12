#!/usr/bin/env python3
"""Stateless helper server: FZU SSO login -> IBS token, strict IBS CORS proxy, and allowlisted static files.

Privacy & statelessness guarantee:
- Does not persist any account, password, token, or booking data to disk or memory across requests.
- Does not log request bodies, auth headers, credentials, tokens, or query strings.
- All user data lives strictly in the user's own browser localStorage.
"""

from __future__ import annotations

import base64
import http.cookiejar
import json
import os
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    from Crypto.Cipher import AES
    from Crypto.Util.Padding import pad
except ImportError:  # 允许在未装 pycryptodome 时仍能提供静态页面
    AES = None  # type: ignore[assignment]
    pad = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parent
HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8765"))
CORS_ALLOW_ORIGIN = os.environ.get("CORS_ALLOW_ORIGIN", "").strip()

SSO = "https://sso.fzu.edu.cn"
AIOT = "https://aiot.fzu.edu.cn"
AIOT_HOST = "aiot.fzu.edu.cn"
ALLOWED_FZU_DOMAIN = "fzu.edu.cn"
IBS_GET_TOKEN = f"{AIOT}/api/admin/sso/getIbsToken"
UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

# 仅允许转发前端实际使用的学校学习中心 IBS 接口，杜绝路径穿越与开放代理（SSRF）
ALLOWED_PROXY_PATHS = frozenset(
    {
        "/ibs/user/info",
        "/ibs/system/app/queryExplain",
        "/ibs/system/app/querySpacePage",
        "/ibs/region/app/queryRegion",
        "/ibs/spaceAppoint/app/queryStationStatusByTime",
        "/ibs/spaceAppoint/app/addSpaceAppoint",
        "/ibs/spaceAppoint/app/queryMyAppoint",
        "/ibs/spaceAppoint/app/revocationAppointApp",
        "/ibs/station/app/signIn",
    }
)

# 静态文件白名单：不暴露后端代码、工具脚本、抓包文件、压缩包及隐藏目录
ALLOWED_STATIC_FILES = frozenset(
    {
        "reserve.html",
        "advanced.html",
        "app.js",
        "seat_layout.js",
    }
)
ALLOWED_ASSET_SUFFIXES = frozenset({".webp", ".jpg", ".jpeg", ".png", ".svg", ".ico"})

_SENSITIVE_PARAM_RE = re.compile(
    r"(?i)([?&#]?(?:token|password|passwd|pwd|ticket|code|execution|croypto)=)([^&\s\"'#]+)"
)
_REQ_QUERY_RE = re.compile(r'("(?:GET|POST|PUT|DELETE|HEAD|OPTIONS|PATCH)\s+[^?\s"]+)\?[^"\s]*')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Disable auto-redirect so Location fragments like #/?token= are preserved and SSRF redirects are blocked."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_SSL_CONTEXT = ssl.create_default_context()
_PROXY_OPENER = urllib.request.build_opener(
    NoRedirect(),
    urllib.request.HTTPSHandler(context=_SSL_CONTEXT),
)


def is_allowed_fzu_url(url: str) -> bool:
    """Allow only HTTPS requests to fzu.edu.cn or its subdomains without embedded credentials."""
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        return False
    if parsed.scheme != "https":
        return False
    if parsed.username or parsed.password:
        return False
    host = (parsed.hostname or "").lower()
    return host == ALLOWED_FZU_DOMAIN or host.endswith(f".{ALLOWED_FZU_DOMAIN}")


def redact_sensitive(text: str) -> str:
    if not text:
        return ""
    return _SENSITIVE_PARAM_RE.sub(r"\1[redacted]", text)


def sanitize_log_line(msg: str) -> str:
    msg = _REQ_QUERY_RE.sub(r"\1?[redacted]", msg)
    return redact_sensitive(msg)


def aes_ecb_encrypt_b64key(key_b64: str, plaintext: str) -> str:
    if AES is None or pad is None:
        raise RuntimeError("服务端缺少 pycryptodome 依赖，请先安装 requirements.txt")
    key = base64.b64decode(key_b64)
    cipher = AES.new(key, AES.MODE_ECB)
    ct = cipher.encrypt(pad(plaintext.encode("utf-8"), AES.block_size))
    return base64.b64encode(ct).decode("ascii")


def extract_hidden(html: str, elem_id: str) -> str:
    m = re.search(rf'id="{re.escape(elem_id)}"[^>]*>\s*([^<]*)', html)
    return m.group(1).strip() if m else ""


def extract_token_from_url(url: str) -> str | None:
    if not url:
        return None
    m = re.search(r"[#?&]token=([0-9a-fA-F-]{20,})", url)
    return m.group(1) if m else None


def extract_any_token(text: str) -> str | None:
    if not text:
        return None
    m = re.search(
        r"(?:aiot\.fzu\.edu\.cn/ibs/?#/\?token=|token=)([0-9a-fA-F-]{20,})",
        text,
    )
    return m.group(1) if m else None


class Client:
    """Per-request ephemeral HTTP client; discarded immediately after each login call."""

    def __init__(self) -> None:
        self.cj = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(self.cj),
            NoRedirect(),
            urllib.request.HTTPSHandler(context=_SSL_CONTEXT),
        )

    def once(
        self,
        url: str,
        method: str = "GET",
        data: bytes | None = None,
        headers: dict | None = None,
    ):
        if not is_allowed_fzu_url(url):
            raise ValueError("blocked redirect outside fzu.edu.cn")
        hdrs = {
            "User-Agent": UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
        if headers:
            hdrs.update(headers)
        req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        try:
            resp = self.opener.open(req, timeout=30)
        except urllib.error.HTTPError as e:
            resp = e
        status = getattr(resp, "status", None) or resp.getcode()
        loc = resp.headers.get("Location")
        content = resp.read()
        return status, loc, content, resp.headers

    def follow(
        self,
        url: str,
        method: str = "GET",
        data: bytes | None = None,
        headers: dict | None = None,
        max_hops: int = 20,
    ):
        history = []
        current = url
        m = method
        body = data
        hdrs = dict(headers or {})
        content = b""
        status = 0

        for _ in range(max_hops):
            if not is_allowed_fzu_url(current):
                return current, content, history, status, None
            status, loc, content, _resp_headers = self.once(
                current, method=m, data=body, headers=hdrs
            )
            abs_loc = urllib.parse.urljoin(current, loc) if loc else None
            item = {
                "url": current,
                "status": status,
                "location": abs_loc or loc,
            }
            history.append(item)

            # Capture token from Location (including #fragment) BEFORE following
            for candidate in (abs_loc, loc, current):
                tok = extract_token_from_url(candidate or "")
                if tok:
                    return current, content, history, status, tok

            # Capture token from body
            try:
                text = content.decode("utf-8", errors="ignore")
            except Exception:
                text = ""
            tok = extract_any_token(text)
            if tok:
                return current, content, history, status, tok

            if status in (301, 302, 303, 307, 308) and abs_loc:
                if not is_allowed_fzu_url(abs_loc):
                    return current, content, history, status, None
                current = abs_loc
                m = "GET"
                body = None
                hdrs.pop("Content-Type", None)
                continue

            return current, content, history, status, None

        return current, content, history, status, None


def build_service_url() -> str:
    return (
        f"{SSO}/oauth2.0/callbackAuthorize?"
        + urllib.parse.urlencode(
            {
                "client_id": "wlwxt",
                "redirect_uri": IBS_GET_TOKEN,
                "response_type": "code",
                "client_name": "CasOAuthClient",
            }
        )
    )


def build_login_page_url() -> str:
    return f"{SSO}/login?" + urllib.parse.urlencode(
        {"service": build_service_url(), "client_id": "wlwxt"}
    )


def summarize_chain(history: list[dict]) -> list[str]:
    result = []
    for h in history[-12:]:
        raw = h.get("location") or h.get("url") or ""
        result.append(f"{h.get('status')} {redact_sensitive(raw)[:110]}")
    return result


def login_with_password(username: str, password: str) -> dict:
    client = Client()
    history: list[dict] = []

    # 1) Start OAuth authorize -> usually 302 to login?service=...
    auth_url = (
        f"{SSO}/oauth2.0/authorize?"
        + urllib.parse.urlencode(
            {
                "response_type": "code",
                "client_id": "wlwxt",
                "redirect_uri": IBS_GET_TOKEN,
            }
        )
    )
    page_url, content, hist, status, tok = client.follow(auth_url)
    history.extend(hist)
    if tok:
        return {"ok": True, "token": tok}

    html = content.decode("utf-8", errors="ignore")
    if "getIbsToken" in page_url and "code=" in page_url:
        page_url, content, hist, status, tok = client.follow(page_url)
        history.extend(hist)
        if tok:
            return {"ok": True, "token": tok}

    # Ensure we are on a login page with crypto fields
    if "login-page-flowkey" not in html:
        page_url, content, hist, status, tok = client.follow(build_login_page_url())
        history.extend(hist)
        if tok:
            return {"ok": True, "token": tok}
        html = content.decode("utf-8", errors="ignore")

    croypto = extract_hidden(html, "login-croypto")
    execution = extract_hidden(html, "login-page-flowkey")
    captcha_url = extract_hidden(html, "captcha-url")

    if not croypto or not execution:
        return {
            "ok": False,
            "error": "未能解析登录页（croypto/execution）",
            "chain": summarize_chain(history),
        }

    if captcha_url:
        return {
            "ok": False,
            "error": "当前需要图形验证码，请改用手动粘贴 token",
            "chain": summarize_chain(history),
        }

    enc_pwd = aes_ecb_encrypt_b64key(croypto, password)
    captcha_payload = aes_ecb_encrypt_b64key(croypto, json.dumps({}))

    form = {
        "username": username,
        "password": enc_pwd,
        "type": "UsernamePassword",
        "execution": execution,
        "_eventId": "submit",
        "geolocation": "",
        "croypto": croypto,
        "captcha_code": "",
        "captcha_payload": captcha_payload,
    }
    body = urllib.parse.urlencode(form).encode("utf-8")
    post_url = f"{SSO}/login"

    _page_url2, content2, hist2, status2, tok = client.follow(
        post_url,
        method="POST",
        data=body,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Origin": SSO,
            "Referer": page_url,
        },
    )
    history.extend(hist2)
    if tok:
        return {"ok": True, "token": tok}

    for h in hist2:
        loc = h.get("location") or ""
        if "getIbsToken" in loc and "code=" in loc:
            _, _, hist3, _, tok = client.follow(loc)
            history.extend(hist3)
            if tok:
                return {"ok": True, "token": tok}

    for h in hist2:
        loc = h.get("location") or ""
        if "ticket=" in loc or "callbackAuthorize" in loc:
            _, _, hist3, _, tok = client.follow(loc)
            history.extend(hist3)
            if tok:
                return {"ok": True, "token": tok}

    _page_url3, _content3, hist3, _status3, tok = client.follow(auth_url)
    history.extend(hist3)
    if tok:
        return {"ok": True, "token": tok}

    html2 = content2.decode("utf-8", errors="ignore")
    err = extract_hidden(html2, "login-error-code")
    chain = summarize_chain(history)

    if status2 == 401 or (
        status2 == 200
        and "login-croypto" in html2
        and not any("ticket=" in (h.get("location") or "") for h in hist2)
    ):
        hint = "疑似账号或密码错误。请确认是「统一身份认证」密码（不是 WiFi/超星等）"
    elif any("app.fzu.edu.cn" in (h.get("location") or "") for h in history):
        hint = "跳转进入了校园 App OAuth，纯账密可能不够，请改用手动 Token"
    elif any("getIbsToken" in (h.get("location") or h.get("url") or "") for h in history):
        hint = "已到达 getIbsToken 但未解析到 token，请改用手动 Token 或反馈问题"
    else:
        hint = "SSO 未完成跳转。可能需要验证码/二次认证，或密码不正确"

    if err:
        hint = f"SSO 错误码 {err}；{hint}"

    return {
        "ok": False,
        "error": f"登录未拿到 token（最后 HTTP {status2}）",
        "login_error_code": err or None,
        "chain": chain,
        "hint": hint,
    }


def _valid_token_header(token: str) -> bool:
    if not token or len(token) > 256:
        return False
    return not any(ord(ch) < 32 or ord(ch) == 127 for ch in token)


def fetch_user_info(token: str) -> dict:
    if not _valid_token_header(token):
        return {"code": "401", "msg": "invalid token"}
    req = urllib.request.Request(
        f"{AIOT}/api/ibs/user/info",
        data=b"{}",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "token": token,
            "User-Agent": UA,
        },
        method="POST",
    )
    try:
        with _PROXY_OPENER.open(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8", errors="ignore"))
    except urllib.error.HTTPError as e:
        return {
            "code": str(e.code),
            "msg": e.read().decode("utf-8", errors="ignore")[:300],
        }
    except Exception:
        return {"code": "502", "msg": "用户信息接口暂不可用"}


def proxy_api(path: str, payload: dict, token: str) -> tuple[int, str]:
    """Forward one allowlisted IBS API call to aiot.fzu.edu.cn (CORS fallback)."""
    if path not in ALLOWED_PROXY_PATHS:
        return 400, json.dumps({"code": "bad_request", "msg": "path not allowed"}, ensure_ascii=False)
    if not _valid_token_header(token):
        return 401, json.dumps({"code": "unauthorized", "msg": "missing or invalid token"}, ensure_ascii=False)

    target_url = f"{AIOT}/api{path}"
    parsed = urllib.parse.urlparse(target_url)
    if parsed.scheme != "https" or parsed.netloc != AIOT_HOST:
        return 400, json.dumps({"code": "bad_request", "msg": "invalid target"}, ensure_ascii=False)

    data = json.dumps(payload or {}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        target_url,
        data=data,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/plain, */*",
            "token": token,
            "User-Agent": UA,
        },
        method="POST",
    )
    try:
        with _PROXY_OPENER.open(req, timeout=45) as resp:
            return resp.status, resp.read().decode("utf-8", errors="ignore")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", errors="ignore")
    except Exception:
        return 502, json.dumps(
            {"code": "proxy_error", "msg": "上游学校接口请求失败，请稍后重试"},
            ensure_ascii=False,
        )


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def _cors(self):
        origin = (self.headers.get("Origin") or "").strip()
        if not origin:
            return
        allowed = None
        if CORS_ALLOW_ORIGIN:
            if CORS_ALLOW_ORIGIN == "*" or origin == CORS_ALLOW_ORIGIN:
                allowed = CORS_ALLOW_ORIGIN
        else:
            host = (self.headers.get("Host") or "").strip()
            parsed = urllib.parse.urlparse(origin)
            is_same_host = bool(
                host and parsed.netloc == host and parsed.scheme in ("http", "https")
            )
            is_local_bind = HOST in ("127.0.0.1", "localhost", "::1")
            is_local_origin = origin == "null" or (
                parsed.scheme in ("http", "https")
                and parsed.hostname in ("127.0.0.1", "localhost")
            )
            if is_same_host or (is_local_bind and is_local_origin):
                allowed = origin
        if allowed:
            self.send_header("Access-Control-Allow-Origin", allowed)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, token")

    def _json(self, code: int, obj: dict):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self._cors()
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_text(self, code: int, text: str, content_type: str):
        data = text.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self._cors()
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self, max_bytes: int = 1_000_000) -> dict:
        raw_len = self.headers.get("Content-Length") or "0"
        try:
            n = int(raw_len)
        except ValueError as e:
            raise ValueError("invalid content-length") from e
        if n <= 0:
            return {}
        if n > max_bytes:
            raise ValueError("request body too large")
        raw = self.rfile.read(n)
        parsed = json.loads(raw.decode("utf-8") or "{}")
        if not isinstance(parsed, dict):
            raise ValueError("json body must be an object")
        return parsed

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        super().end_headers()

    def list_directory(self, path):
        self.send_error(404, "Not Found")
        return None

    def translate_path(self, path):
        resolved = super().translate_path(path)
        try:
            target = Path(resolved).resolve()
            rel = target.relative_to(ROOT)
        except Exception:
            return str(ROOT / "__not_found__")

        if any(part.startswith(".") for part in rel.parts):
            return str(ROOT / "__not_found__")
        if len(rel.parts) == 1 and rel.parts[0] in ALLOWED_STATIC_FILES:
            return str(target)
        if (
            len(rel.parts) == 2
            and rel.parts[0] == "assets"
            and rel.suffix.lower() in ALLOWED_ASSET_SUFFIXES
            and target.is_file()
        ):
            return str(target)
        return str(ROOT / "__not_found__")

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            return self._json(
                200,
                {
                    "ok": True,
                    "service": "fzu-study-seat",
                    "version": 2,
                    "stateless": True,
                },
            )
        if parsed.path in ("/", "/index.html"):
            self.send_response(302)
            self.send_header("Location", "/reserve.html")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        return super().do_GET()

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/login":
            try:
                body = self._read_json_body(max_bytes=65_536)
            except Exception:
                return self._json(400, {"ok": False, "error": "invalid json"})
            username = str(body.get("username") or "").strip()
            password = str(body.get("password") or "")
            if not username or not password:
                return self._json(
                    400, {"ok": False, "error": "username/password required"}
                )
            try:
                result = login_with_password(username, password)
                if result.get("ok") and result.get("token"):
                    info = fetch_user_info(result["token"])
                    result["userInfo"] = info
                    if str(info.get("code")) not in ("0", "200", None) and not (
                        info.get("data") or {}
                    ).get("user"):
                        result["warn"] = "token 已拿到但 user/info 校验异常"
                return self._json(200, result)
            except RuntimeError as e:
                return self._json(500, {"ok": False, "error": str(e)})
            except Exception:
                return self._json(
                    500,
                    {"ok": False, "error": "登录服务内部异常，请稍后重试或改用手动 Token"},
                )
        if parsed.path == "/api/proxy":
            try:
                body = self._read_json_body(max_bytes=262_144)
            except Exception:
                return self._json(400, {"code": "bad_request", "msg": "invalid json"})
            path = str(body.get("path") or "")
            token = str(body.get("token") or self.headers.get("token") or "")
            payload = body.get("body") or {}
            if not isinstance(payload, dict):
                return self._json(
                    400, {"code": "bad_request", "msg": "body must be an object"}
                )
            status, text = proxy_api(path, payload, token)
            return self._send_text(status, text, "application/json; charset=utf-8")
        return self._json(404, {"ok": False, "error": "not found"})

    def log_message(self, fmt, *args):
        msg = fmt % args if args else fmt
        print("[server]", sanitize_log_line(msg), flush=True)


class SeatServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    try:
        httpd = SeatServer((HOST, PORT), Handler)
    except OSError as e:
        print(f"无法监听 {HOST}:{PORT}：{e}")
        print("可能已有服务在运行，先执行：pkill -f login_server.py")
        return
    print(f"Listening on http://{HOST}:{PORT}/reserve.html (stateless mode)")
    print("Login API: POST /api/login")
    print("Proxy API: POST /api/proxy (allowlisted IBS endpoints only)")
    print("Health:    GET  /api/health")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
