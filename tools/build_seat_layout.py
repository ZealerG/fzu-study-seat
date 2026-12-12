#!/usr/bin/env python3
"""Rebuild seat_layout.js and local floor/fire images from the FZU IBS models.

Only needs the Python standard library + Pillow:
    python3 -m pip install pillow

Usage:
    python3 tools/build_seat_layout.py

The generated files are:
    seat_layout.js
    assets/floor-4f.webp
    assets/floor-5f.webp
    assets/fire-4f.jpg
    assets/fire-5f.jpg
"""

from __future__ import annotations

import json
import math
import re
import urllib.request
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
MODEL_BASE = "https://aiot.fzu.edu.cn/ibs/model"
ASSET_BASE = "https://aiot.fzu.edu.cn/ibs/assets"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36"
FLOORS = ("4", "5")
TEXTURE_SIZE = 1600
FIRE_SIZE = 1600


def fetch(url: str, dest: Path) -> Path:
    if dest.exists() and dest.stat().st_size > 1000:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = resp.read()
    dest.write_bytes(data)
    return dest


def yaw_degrees(node: dict) -> float:
    """Extract rotation around Y from a glTF node quaternion."""
    rot = node.get("rotation")
    if not rot:
        return 0.0
    x, y, z, w = rot
    # For a pure Y rotation this reduces to 2*atan2(y, w).
    t0 = 2.0 * (w * y + x * z)
    t1 = 1.0 - 2.0 * (y * y + z * z)
    deg = math.degrees(math.atan2(t0, t1))
    # Normalize to (-180, 180]
    while deg <= -180:
        deg += 360
    while deg > 180:
        deg -= 360
    return round(deg, 1)


def node_world_bounds(node: dict, accessor: dict) -> tuple[float, float, float, float]:
    scale = node.get("scale") or [1.0, 1.0, 1.0]
    trans = node.get("translation") or [0.0, 0.0, 0.0]
    mn = accessor["min"]
    mx = accessor["max"]
    x0 = mn[0] * scale[0] + trans[0]
    x1 = mx[0] * scale[0] + trans[0]
    z0 = mn[2] * scale[2] + trans[2]
    z1 = mx[2] * scale[2] + trans[2]
    return (min(x0, x1), min(z0, z1), max(x0, x1), max(z0, z1))


def build_floor(floor: str) -> dict:
    gltf_path = ROOT / ".cache" / f"{floor}F.gltf"
    fetch(f"{MODEL_BASE}/{floor}F/1.gltf", gltf_path)
    gltf = json.loads(gltf_path.read_text())

    seat_re = re.compile(rf"^{floor}F(\d+(?:-\d+)?)$")
    seats = []
    plane = None

    for node in gltf.get("nodes", []):
        name = node.get("name") or ""
        if node.get("mesh") is None:
            continue
        if "Plane" in name or name.endswith("Plane003") or name.endswith("Plane002"):
            if plane is None:
                plane = node
            continue
        match = seat_re.match(name)
        if not match:
            continue
        mesh = gltf["meshes"][node["mesh"]]
        prim = mesh["primitives"][0]
        acc = gltf["accessors"][prim["attributes"]["POSITION"]]
        scale = node.get("scale") or [1.0, 1.0, 1.0]
        mn, mx = acc["min"], acc["max"]
        w = (mx[0] - mn[0]) * scale[0]
        d = (mx[2] - mn[2]) * scale[2]
        tx, _, tz = node.get("translation") or [0.0, 0.0, 0.0]
        seats.append([
            match.group(1),
            round(tx, 3),
            round(tz, 3),
            round(w, 3),
            round(d, 3),
            yaw_degrees(node),
        ])

    if plane is None:
        raise RuntimeError(f"{floor}F: plane node not found")

    plane_mesh = gltf["meshes"][plane["mesh"]]
    plane_prim = plane_mesh["primitives"][0]
    plane_acc = gltf["accessors"][plane_prim["attributes"]["POSITION"]]
    x0, z0, x1, z1 = node_world_bounds(plane, plane_acc)

    image_uri = None
    materials = gltf.get("materials", [])
    for mat in materials:
        pbr = mat.get("pbrMetallicRoughness") or {}
        base = pbr.get("baseColorTexture")
        if base is not None:
            tex = gltf["textures"][base["index"]]
            image_uri = gltf["images"][tex["source"]]["uri"]
            break
    if not image_uri:
        raise RuntimeError(f"{floor}F: no floor texture found")

    tex_path = ROOT / ".cache" / f"{floor}F_{Path(image_uri).name}"
    fetch(f"{MODEL_BASE}/{floor}F/{image_uri}", tex_path)
    # 官方贴图带透明通道（透明区域在 App 中显示为白色地板），先合成到白底再缩放
    img = Image.open(tex_path).convert("RGBA")
    white = Image.new("RGBA", img.size, (255, 255, 255, 255))
    img = Image.alpha_composite(white, img).convert("RGB")
    img = img.resize((TEXTURE_SIZE, TEXTURE_SIZE), Image.Resampling.LANCZOS)
    out_tex = ASSETS / f"floor-{floor}f.webp"
    out_tex.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_tex, "WEBP", quality=84, method=6)

    return {
        "floor": int(floor),
        "texture": f"assets/floor-{floor}f.webp",
        "bounds": [round(x0, 4), round(z0, 4), round(x1, 4), round(z1, 4)],
        "seats": sorted(seats, key=lambda s: (s[0].split("-")[0], s[0])),
    }


def build_fire_images() -> None:
    for floor in FLOORS:
        source = f"{ASSET_BASE}/fire{floor}F-" + (
            "c5ae7489.jpg" if floor == "4" else "ea06afd2.jpg"
        )
        raw = ROOT / ".cache" / f"fire{floor}F.jpg"
        fetch(source, raw)
        img = Image.open(raw).convert("RGB")
        width = FIRE_SIZE
        height = round(img.height * width / img.width)
        img = img.resize((width, height), Image.Resampling.LANCZOS)
        img.save(ASSETS / f"fire-{floor}f.jpg", "JPEG", quality=82, optimize=True)
        print(f"fire-{floor}f.jpg {width}x{height}")


def main() -> None:
    ASSETS.mkdir(parents=True, exist_ok=True)
    data = {}
    for floor in FLOORS:
        info = build_floor(floor)
        data[floor] = info
        print(
            f"{floor}F: {len(info['seats'])} seats, bounds={info['bounds']}, "
            f"texture={info['texture']}"
        )
    build_fire_images()

    payload = {"version": 1, "app": "fzu-seat-helper", "floors": data}
    js = "// Generated by tools/build_seat_layout.py - do not edit by hand.\n"
    js += "window.SEAT_LAYOUT = " + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n"
    (ROOT / "seat_layout.js").write_text(js, encoding="utf-8")
    print(f"seat_layout.js {len(js) / 1024:.1f} KB")
    for f in sorted(ASSETS.glob("*")):
        print(f"assets/{f.name} {f.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
