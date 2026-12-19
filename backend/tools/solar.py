"""show_solar_system: heliocentric positions of the eight planets right now (Astropy built-in ephemeris).

No Elasticsearch involved; it gives the 3D view a real, time-stamped solar system to fly to.
"""
from datetime import datetime, timezone

from backend.agent.state import Session
from backend.tools.base import ToolError, ToolResult

PLANETS = [  # (中文名, astropy key, English)
    ("水星", "mercury", "Mercury"), ("金星", "venus", "Venus"), ("地球", "earth", "Earth"),
    ("火星", "mars", "Mars"), ("木星", "jupiter", "Jupiter"), ("土星", "saturn", "Saturn"),
    ("天王星", "uranus", "Uranus"), ("海王星", "neptune", "Neptune"),
]
_ALIASES = {**{zh: zh for zh, _, _ in PLANETS}, **{en.lower(): zh for zh, _, en in PLANETS},
            **{k: zh for zh, k, _ in PLANETS}, "太阳": "太阳", "sun": "太阳"}

SCHEMA = {
    "type": "function",
    "function": {
        "name": "show_solar_system",
        "description": (
            "在星图中切换到太阳系视图，给出此刻八大行星的日心位置（Astropy 内置星历，黄道坐标，单位 AU）。"
            "用户说“定位到太阳系”“看看土星在哪”“回到地球”时调用；focus 为要聚焦的天体（中文名，如 土星、地球、太阳）。"
        ),
        "parameters": {
            "type": "object",
            "properties": {"focus": {"type": "string", "description": "要聚焦的天体：太阳、水星、金星、地球、火星、木星、土星、天王星、海王星"}},
        },
    },
}


def snapshot() -> dict:
    from astropy.coordinates import BarycentricMeanEcliptic, ICRS, get_body_barycentric
    from astropy.time import Time

    now = Time.now()
    sun = get_body_barycentric("sun", now, ephemeris="builtin")
    frame = BarycentricMeanEcliptic(equinox="J2000")
    bodies = []
    for zh, key, en in PLANETS:
        rel = get_body_barycentric(key, now, ephemeris="builtin") - sun
        x, y, z = (float(v) for v in ICRS(rel).transform_to(frame).cartesian.xyz.to_value("AU"))
        bodies.append({"name": zh, "key": key, "en": en, "xyz_au": [round(x, 4), round(y, 4), round(z, 4)],
                       "r_au": round((x * x + y * y + z * z) ** 0.5, 3)})
    return {"epoch": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"), "bodies": bodies}


def show_solar_system(session: Session, args: dict) -> ToolResult:
    raw = (args.get("focus") or "").strip()
    focus = _ALIASES.get(raw.lower() if raw.isascii() else raw) if raw else None
    if raw and not focus:
        raise ToolError(f"不认识“{raw}”，可选：太阳、" + "、".join(zh for zh, _, _ in PLANETS))
    snap = snapshot()
    hits = [{"name": b["name"], "r_au": b["r_au"]} for b in snap["bodies"]]
    res = ToolResult(
        tool="show_solar_system",
        status="ok",
        total=len(hits),
        hits=hits,
        searched=f"Astropy 内置星历，{snap['epoch']} 时刻八大行星的日心黄道坐标（J2000）",
        sources=["Astropy built-in ephemeris"],
        extra={"epoch": snap["epoch"], "focus": focus,
               "note": "视图中距离与大小均经压缩，仅为示意；参考圆不是真实轨道"},
        summary=f"太阳系视图（{snap['epoch']}）" + (f"，聚焦{focus}" if focus else ""),
    )
    res.ui_actions.append({"type": "solar", "focus": focus, **snap})
    return res
