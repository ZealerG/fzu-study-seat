<div align="center">

# 福大学习中心座位预约助手 (`fzu-study-seat`)

**基于福州大学学习中心（`aiot.fzu.edu.cn`）接口与官方 3D 模型还原的无状态 Web 选座工具**

![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)
![Architecture](https://img.shields.io/badge/Architecture-Stateless%20%2F%20Zero%20Storage-18A058)
![Data](https://img.shields.io/badge/User%20Data-Browser%20localStorage%20Only-FF2435)
![Floors](https://img.shields.io/badge/Floors-4F%20(796)%20%7C%205F%20(115)-F08C00)

[功能亮点](#功能亮点) · [架构与隐私图示](#架构与隐私原理) · [预约流程](#核心预约流程) · [楼层预览](#楼层与座位平面图) · [快速开始](#快速开始) · [使用指南](#使用指南) · [参考与排查](#参考资料与排查)

</div>

> **零存储隐私声明**：服务端不存储任何用户的账号、密码、Token 或预约记录，也不记录敏感请求日志；所有账号与偏好数据仅保存在用户本机浏览器的 `localStorage` 中。
>
> **合规提示**：仅供个人学习与日常预约便利使用。请遵守学校预约规则，合理使用，切勿恶意占座或高频刷接口。

---

## 功能亮点

| 模块 | 说明 |
| :--- | :--- |
| **真实 3D 还原座位图** | 从官方 glTF 模型提取 4F（794 可见 / 796 总计）与 5F（115 / 115）真实座位坐标与楼层贴图，支持缩放与 2.1× 选中锁定聚焦环 |
| **多时段交集选座** | 单日最多选 3 段（每段 ≤ 4 小时），内置「一天三段」一键填充，自动筛选**所有已选时段均空闲**的座位并顺序提交 |
| **全流程预约管理** | 综合预约首页、公告预览、我的预约状态筛选、取消预约，以及可签到状态一键调用签到接口（等同门口扫码签到） |
| **桌面优先响应式** | 窗口宽度 ≥ 960px 自动切换桌面双栏工作台（左大座位图 + 右时段与已选卡片），同时完整保留移动端单列交互 |
| **多账号纯本地管理** | 支持统一身份认证账密换 Token、手动粘贴 Token、`#token=` 链接导入以及 JSON 导入 / 导出，全部仅存本地浏览器 |
| **无状态公网安全架构** | 后端零数据库、零敏感日志、9 个 IBS 接口严格白名单防 SSRF、静态资源白名单防泄露，开箱即用可本地运行也可公网部署 |

---

## 架构与隐私原理

### 1. 整体架构与数据流（服务端零存储）

浏览器优先直连学校接口 `aiot.fzu.edu.cn`；仅在「账密登录换 Token」或「浏览器跨域回退」时经由无状态服务 `login_server.py` 转发，且所有账号、Token 与偏好设置始终只落在用户本机浏览器的 `localStorage` 中。

![fzu-study-seat 无状态架构与数据流](docs/images/architecture.jpg)

### 2. 无状态账密登录时序

![无状态账密登录换取 Token 流程](docs/images/login-flow.jpg)

---

## 核心预约流程

多时段预约时，前端会并发查询所有已选时段的空座状态并取交集，确保选中的单个座位在全天多个时段都连续可约：

![多时段交集选座与预约流程](docs/images/booking-flow.jpg)

---

## 楼层与座位平面图

由 `tools/build_seat_layout.py` 直接解析官方 glTF 3D 模型并压缩生成本地化楼层贴图与坐标数据：

| 4F 平面图（794 可见 / 796 座位） | 5F 平面图（115 可见 / 115 座位） |
| :---: | :---: |
| <img src="assets/floor-4f.webp" alt="4F 楼层平面图" width="380" /> | <img src="assets/floor-5f.webp" alt="5F 楼层平面图" width="380" /> |

| 楼层 | 接口返回座位数 | 模型可见座位数 | 说明 |
| :---: | :---: | :---: | :--- |
| **4F** | 796 | 794 | 有 2 个座位不在官方 3D 模型内，可直接通过搜索框按座位号选中预约 |
| **5F** | 115 | 115 | 全部座位在地图中可见 |

> 座位与模型节点依据 `spaceCode` 后缀精确匹配（例如 `spaceCode = 5A866` 对应模型节点 `5F866`，而非显示编号 `844`），与官方 App 保持一致。

---

## 快速开始

### 方式一：纯静态托管（推荐 · 零后端 / 支持 GitHub Pages / Cloudflare Pages / Vercel / Caddy）

由于 `aiot.fzu.edu.cn` 业务接口原生开放 CORS，本项目无需后端即可直接作为纯静态网页部署（海外服务器与静态托管平台均可直接上线）：

- 只需托管 `index.html`、`reserve.html`、`advanced.html`、`app.js`、`seat_layout.js` 与 `assets/` 目录；
- 用户在国内/校园网络浏览器打开后，点击账号弹窗中的 **「前往福大统一身份认证登录 ↗」**，在学校官网完成登录后复制跳转链接（含 `#/?token=...`）粘贴回来，或把页面内置的 **「📌 导入福大座位 Token」** 拖到浏览器书签栏，在学校页面点一下即可自动回传导入；
- 全程**不在本站输入密码**，服务端零接触、零存储，天然支持验证码与二次认证。

### 方式二：本地运行（含本地账密直登与跨域代理）

```bash
git clone https://github.com/ZealerG/fzu-study-seat.git
cd fzu-study-seat
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
./start.sh
```

看到如下输出即启动成功：

```text
Listening on http://127.0.0.1:8765/reserve.html (stateless mode)
```

浏览器访问 **http://127.0.0.1:8765/reserve.html** 即可使用（本机处于中国大陆/校园网环境时，除「官网登录 / Token」外还可使用「本地账密直登」）。

> 运行时仅需 `pycryptodome`；`pillow` 仅在重新生成楼层平面图与座位坐标时使用。请勿直接双击通过 `file://` 打开页面。

### 方式三：Docker 容器部署

```bash
docker compose up -d --build
```

容器默认以只读根文件系统（`read_only: true`）和非 root 用户监听 `127.0.0.1:8765`，也可直接通过 Python 环境变量运行：`HOST=0.0.0.0 PORT=8765 .venv/bin/python -u login_server.py`（建议前置 Caddy / Nginx 提供 HTTPS）。

> 注意：若部署在海外服务器，服务端直连 `aiot.fzu.edu.cn` 会超时，因此公网访问时请直接使用页面默认的 **「官网登录 / Token」**（由用户本机浏览器直连学校接口）。

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | 监听地址；容器或公网部署时可设为 `0.0.0.0`（或由本机反代转发至 `127.0.0.1`） |
| `PORT` | `8765` | 监听端口 |
| `CORS_ALLOW_ORIGIN` | 空（仅同源） | 默认公网仅放行同源请求，防止第三方站点滥用代理；如需指定独立前端域名可显式设置 |

服务端内置接口：

- `GET /api/health`：健康检查，返回 `{"ok": true, "service": "fzu-study-seat", "version": 2, "stateless": true}`
- `POST /api/login`：无状态转发统一身份认证换取 Token
- `POST /api/proxy`：严格白名单转发 9 个 `/ibs/...` 预约接口（跨域兜底）

---

## 使用指南

### 1. 添加账号（本地存储）

点击页面右上角账号胶囊或底部「账号」：

- **官网登录 / Token（推荐 · 纯静态与海外部署均可用）**：
  1. 点 **「前往福大统一身份认证登录 ↗」**，在官方页面完成登录（密码不经过本站，支持验证码与二次认证）。
  2. 跳转至学习中心后，**复制地址栏完整链接**（含 `#/?token=...`）点「粘贴剪贴板」导入；或把页面里的绿色 **「📌 导入福大座位 Token」** 拖到浏览器书签栏，以后在学校页面点一下书签即可自动回传导入。
- **本地账密直登（可选）**：仅在本机国内网络运行 `login_server.py` 时使用，输入学号与统一身份认证密码实时换取 Token。
- **URL Hash 快速导入**（推荐用 `#token=`，浏览器不会把 `#` 后的内容发给服务端或反向代理日志）：

```text
https://your-domain/reserve.html#token=<uuid>
```

页面识别后会自动导入或切换到对应账号，并立即从地址栏清除 Token。账号列表支持 JSON 导出 / 导入备份（导出文件含 Token，请妥善保管）。

### 2. 一天多时段预约（推荐「一天三段」）

默认提供常用三段快捷填充：

```text
09:00–13:00  |  13:30–17:30  |  18:00–22:00
```

1. 首页进入「学习中心」→ 选择 **4F / 5F** → 点击「我要预约」。
2. 打开「预约时间」，选择日期后点击 **「一天三段：9–13 / 13:30–17:30 / 18–22」**（若当天时段已开始会自动切到次日），或手动组合 1–3 段（半小时粒度、单段 ≤ 4 小时、不可重叠、允许首尾相邻）。
3. 确认后地图仅将**所有时段均可约**的座位标为可选；桌面端右侧「N 段均可约座位」卡片（移动端位于地图下方）同步列出可用座位号。
4. 点选地图、列表或搜索框选座后，地图自动放大约 **2.1 倍** 并以虚线聚焦环锁定居中；点击「确定预约（N 段）」顺序提交。

> 若三段没有共同空座，可改为两段、微调时段或切换楼层；若连续提交中途某段失败，已成功的段仍有效，请前往「我的预约」核对。

### 3. 我的预约与一键签到

- 支持按状态（审核中、可签到 / 已签到、审核不通过、已取消、已失效）筛选、刷新与分页加载。
- 一天三段展示为 3 条独立记录，可分别取消（审核中或开始前 30 分钟以上允许取消，以学校接口为准）。
- 状态为「可签到」时显示 **「签到」** 按钮，确认后直接调用学校签到接口，效果等同于门口扫码签到。

### 4. 高级工具：周计划与多账号轮换

访问 `/advanced.html` 可使用旧版批量工作台（与新版共享同一份浏览器 `localStorage` 账号数据），支持多账号按日轮换、固定座位同步 `spaceId`、预览并执行整周三段计划以及「滚续下一天」。

### 5. 更新官方 3D 座位模型

若学校更新了楼层座位排布，可重新拉取官方 glTF 模型并生成本地坐标与贴图：

```bash
.venv/bin/pip install pillow
.venv/bin/python tools/build_seat_layout.py
```

脚本会自动拉取 `https://aiot.fzu.edu.cn/ibs/model/{4F,5F}/1.gltf`，提取节点坐标/尺寸/旋转角，生成 `seat_layout.js`、`assets/floor-{4f,5f}.webp` 与 `assets/fire-{4f,5f}.jpg`。

---

## 安全与隐私保障

- **零持久化**：无数据库、无账号文件、无跨请求 Session 缓存；每次登录仅使用独立内存 `CookieJar`，响应返回后立即回收。
- **日志脱敏**：`login_server.py` 不打印请求体、认证头、账号、密码及 Token，并自动抹除访问日志中的查询字符串。
- **防 SSRF 与开放代理**：
  - `/api/proxy` 仅放行显式白名单内的 9 个 `https://aiot.fzu.edu.cn/api/ibs/...` 接口，禁用上游 30x 重定向，并校验 `token` 请求头防 CRLF 注入。
  - SSO 登录过程所有跳转严格限定在 `https://*.fzu.edu.cn` 域名内。
- **最小静态暴露与安全头**：仅白名单放行前端必需文件与 `assets/` 图片，禁用目录列表，隐藏后端脚本与隐藏目录；响应统一附带 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`。
- **公网部署提示**：请务必通过 HTTPS（如 Caddy / Nginx）对外提供服务，避免账密在明文 HTTP 中传输。

---

## 参考资料与排查

<details>
<summary><b>接口说明（抓包还原 · 9 个白名单 IBS 接口）</b></summary>

鉴权方式：请求头 `token: <uuid>`，`Content-Type: application/json`。

| 功能 | 接口 | 关键 Body 示例 |
| :--- | :--- | :--- |
| 查空座 | `POST /api/ibs/spaceAppoint/app/queryStationStatusByTime` | `{"beginTime":"2026-12-05 09:00","endTime":"2026-12-05 13:00","floorLike":"5","parentId":null,"region":1}` |
| 预约 | `POST /api/ibs/spaceAppoint/app/addSpaceAppoint` | `{"spaceId":"656","beginTime":"15:00","endTime":"16:00","date":"2026-12-04"}` |
| 我的预约 | `POST /api/ibs/spaceAppoint/app/queryMyAppoint` | `{"currentPage":1,"pageSize":20,"auditStatus":"","spaceName":""}` |
| 取消预约 | `POST /api/ibs/spaceAppoint/app/revocationAppointApp` | `{"id": 2233187}` |
| 签到 | `POST /api/ibs/station/app/signIn` | `{"id": "2233443"}` |
| 用户信息 | `POST /api/ibs/user/info` | `{}` |
| 预约须知 | `POST /api/ibs/system/app/queryExplain` | `{"region":1}` |
| 公告 | `POST /api/ibs/system/app/querySpacePage` | `{"currentPage":1,"pageSize":3}` |
| 区域列表 | `POST /api/ibs/region/app/queryRegion` | `{"currentPage":1,"pageSize":10}` |

补充说明：
- 多时段预约按每段依次调用 `addSpaceAppoint`。
- 签到接口 Body 仅需预约 `id`，无需二维码内容。
- `spaceStatus === 0` 表示可预约；可选范围为 `08:00–22:30`（半小时粒度，最多 3 段、单段最长 4 小时）。
- 手动获取 Token 来源：请求头 `token`、跳转 URL `https://aiot.fzu.edu.cn/ibs/#/?token=<uuid>` 或 `getIbsToken` 响应头 `Location`。

</details>

<details>
<summary><b>常见问题（FAQ）</b></summary>

1. **页面打不开 / 登录按钮无反应**
   确认服务已运行并访问 `http://127.0.0.1:8765/reserve.html`。若端口被占用，可执行 `pkill -f login_server.py && ./start.sh`。
2. **账号密码登录失败**
   - `HTTP 401`：确认输入的是「统一身份认证」密码，而非 WiFi / 超星密码。
   - 触发图形验证码或跳转校园 App 二次认证：请改用手动粘贴 Token。
   - Token 失效 / 过期：重新登录或重新获取 Token。
3. **座位查询失败 / 跨域**
   前端优先直连 `aiot.fzu.edu.cn`，失败时自动回退 `/api/proxy`。可访问 `/api/health` 检查服务是否返回 `{"ok": true, ...}`，并确认服务器网络可达学校接口。
4. **点击座位没反应 / 选不中**
   检查顶部「可约 x / y」是否为 `0`；地图支持双指/滚轮缩放，也可直接从可约座位号列表或搜索框选择；若页面仍是旧缓存，请强刷（`Cmd/Ctrl + Shift + R`）。
5. **找不到某个座位（4F）**
   4F 有 2 个座位不在官方 3D 模型中，在搜索框直接输入座位号即可选中并正常预约。
6. **选了三个时段但没有任何可约座位**
   说明三段无共同空座，可改为两段、错开时段或切换 4F / 5F 重试。
7. **三段预约只成功了一部分**
   提交逐段执行，已成功段仍然有效。请到「我的预约」核对后仅补约剩余时段，勿重复提交整组。
8. **为什么没有取消按钮？**
   仅「审核中（`auditStatus = 0`）」或「可签到且距开始时间 > 30 分钟」的预约支持取消；已签到、已取消、已失效无取消入口。
9. **手动 Token 支持哪些粘贴格式？**
   支持裸 UUID、`https://aiot.fzu.edu.cn/ibs/#/?token=...` 完整链接或 `token=...` 字符串。
10. **账号数据存在哪里？**
    仅保存在本机浏览器 `localStorage` 中，不上传至本项目服务端；导出 JSON 文件含明文 Token，请注意保管。
11. **桌面端显示成单列怎么办？**
    桌面双栏断点为 `960px`，拉宽浏览器窗口至 `960px` 以上即可自动切换。
12. **「签到」按钮不显示或签到失败**
    仅 `auditStatus = 2`（可签到）且在有效签到时间窗内才会生效；过早、已结束或已签到时不可再次签到。

</details>

---

## 目录结构

```text
fzu-study-seat/
├── index.html                # 纯静态部署入口（保留 hash 跳转至 reserve.html）
├── reserve.html              # 新版预约页面（首页 / 楼层 / 选座 / 我的预约）
├── app.js                    # 新版前端核心逻辑与本地状态管理
├── seat_layout.js            # 从官方 3D 模型提取的 4F / 5F 座位坐标数据
├── assets/
│   ├── floor-4f.webp         # 4F 楼层平面贴图
│   ├── floor-5f.webp         # 5F 楼层平面贴图
│   ├── fire-4f.jpg           # 4F 火灾逃生示意图
│   └── fire-5f.jpg           # 5F 火灾逃生示意图
├── docs/
│   └── images/               # README 架构与流程配图
├── advanced.html             # 高级工作台（周计划 / 多账号轮换）
├── login_server.py           # 无状态登录换 Token、白名单代理与静态服务
├── start.sh                  # 一键启动脚本
├── requirements.txt          # Python 依赖清单
├── tools/
│   └── build_seat_layout.py  # 从官方 glTF 模型重新生成座位坐标与贴图
└── README.md
```
