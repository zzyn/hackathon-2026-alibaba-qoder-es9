"""check_visibility: when can a target be observed from an observatory (Astropy; precession & nutation applied).

For the night starting on `date` (Beijing time) it returns astronomical night (Sun < −18°), the target's transit and
maximum altitude, and the windows where the target is above `min_alt` during astronomical night; plus the observable
hours on the 15th of each of the next 12 months, to show the best season. Atmospheric refraction is ignored.
"""
from datetime import date as Date, datetime, timedelta, timezone

import numpy as np

from backend.agent.state import Session
from backend.tools.base import ToolError, ToolResult
from backend.tools.resolve import resolve

BJT = timezone(timedelta(hours=8))
SITES = {
    "兴隆": {"name": "国家天文台兴隆观测站", "lat": 40.3933, "lon": 117.575, "height": 900},
    "丽江": {"name": "云南天文台丽江高美古观测站", "lat": 26.6951, "lon": 100.0302, "height": 3200},
    "佘山": {"name": "上海天文台佘山观测站", "lat": 31.0961, "lon": 121.1867, "height": 100},
}

SCHEMA = {
    "type": "function",
    "function": {
        "name": "check_visibility",
        "description": (
            "计算目标在某观测站某一晚的可观测性：天文夜时段、过中天时间与最高高度角、高于 min_alt 的可观测窗口，"
            "以及未来 12 个月每晚可观测时长（看最佳季节）。用户问“能不能观测/什么时候观测/哪个季节最好”时调用；"
            "整理观测提案前也应调用，作为提案的可观测性证据。target 省略时用当前目标。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "target": {"type": "string"},
                "site": {"type": "string", "enum": list(SITES), "description": "观测站，默认 兴隆"},
                "date": {"type": "string", "description": "观测当晚的日期（北京时间，YYYY-MM-DD），默认今天"},
                "min_alt": {"type": "number", "description": "最低高度角（度），默认 30，范围 10–80"},
            },
        },
    },
}


def _hm(t) -> str:
    return t.to_datetime(timezone=BJT).strftime("%H:%M")


def _night(coord, site, day: Date, step_min: int, min_alt: float):
    from astropy.coordinates import AltAz, get_sun
    from astropy.time import Time
    import astropy.units as u

    noon = datetime(day.year, day.month, day.day, 12, tzinfo=BJT)
    times = Time(noon) + np.arange(0, 24 * 60 + 1, step_min) * u.min
    frame = AltAz(obstime=times, location=site)
    sun = get_sun(times).transform_to(frame).alt.deg
    alt = coord.transform_to(frame).alt.deg
    return times, sun, alt, (sun < -18) & (alt >= min_alt)


def check_visibility(session: Session, args: dict) -> ToolResult:
    from astropy.utils import iers
    iers.conf.auto_download = False  # never block on downloading Earth-orientation tables
    from astropy.coordinates import EarthLocation, SkyCoord
    import astropy.units as u

    key = args.get("site") or "兴隆"
    if key not in SITES:
        raise ToolError(f"site 只能是 {list(SITES)}")
    min_alt = args.get("min_alt", 30)
    if not isinstance(min_alt, (int, float)) or not 10 <= min_alt <= 80:
        raise ToolError("min_alt 需在 10–80 度之间")
    try:
        day = Date.fromisoformat(args["date"]) if args.get("date") else datetime.now(BJT).date()
    except ValueError:
        raise ToolError("date 格式应为 YYYY-MM-DD")
    doc = resolve(session, args.get("target"), allow_host=True)
    s = SITES[key]
    site = EarthLocation(lat=s["lat"] * u.deg, lon=s["lon"] * u.deg, height=s["height"] * u.m)
    coord = SkyCoord(ra=doc["ra"] * u.deg, dec=doc["dec"] * u.deg)

    times, sun, alt, ok = _night(coord, site, day, 5, min_alt)
    dark = sun < -18
    night = {"start": _hm(times[np.argmax(dark)]) if dark.any() else None,
             "end": _hm(times[len(dark) - 1 - np.argmax(dark[::-1])]) if dark.any() else None,
             "hours": round(dark.sum() * 5 / 60, 1)}
    i_max = int(np.argmax(alt))
    windows, start = [], None
    for i, flag in enumerate(list(ok) + [False]):
        if flag and start is None:
            start = i
        elif not flag and start is not None:
            seg = alt[start:i]
            windows.append({"start": _hm(times[start]), "end": _hm(times[i - 1]), "hours": round((i - start) * 5 / 60, 1),
                            "best_alt": round(float(seg.max()), 1),
                            "min_airmass": round(float(1 / np.sin(np.radians(seg.max()))), 2)})
            start = None
    obs_hours = round(float(ok.sum()) * 5 / 60, 1)

    monthly = []
    for k in range(12):
        m = (day.month - 1 + k) % 12 + 1
        y = day.year + (day.month - 1 + k) // 12
        _, _, _, okm = _night(coord, site, Date(y, m, 15), 10, min_alt)
        monthly.append({"month": f"{y}-{m:02d}", "hours": round(float(okm.sum()) * 10 / 60, 1)})
    best = max(monthly, key=lambda x: x["hours"]) if any(x["hours"] > 0 for x in monthly) else None
    never_rises = 90 - abs(s["lat"] - doc["dec"]) < min_alt

    curve = [{"t": _hm(times[i]), "alt": round(float(alt[i]), 1), "sun": round(float(sun[i]), 1)} for i in range(0, len(times), 2)]
    name = doc["pl_name"]
    summary = (f"{name} 于 {s['name']} {day.isoformat()} 当晚：天文夜 {night['hours']} 小时，"
               f"高于 {min_alt:g}° 可观测 {obs_hours} 小时；最高 {alt[i_max]:.1f}°（{_hm(times[i_max])}）；"
               + (f"最佳月份 {best['month']}（每晚约 {best['hours']} 小时）" if best else
                  f"未来 12 个月均不可观测" + (f"（赤纬 {doc['dec']:.1f}°，在该站过中天最高仅 {90 - abs(s['lat'] - doc['dec']):.1f}°）" if never_rises else "")))
    res = ToolResult(
        tool="check_visibility",
        status="ok" if obs_hours > 0 else "empty",
        total=len(windows),
        hits=windows,
        searched=(f"Astropy 计算（含岁差章动，不含大气折射）：{s['name']}（北纬 {s['lat']}°，东经 {s['lon']}°），"
                  f"{day.isoformat()} 12:00 起 24 小时（北京时间），天文夜 = 太阳低于 −18°，最低高度角 {min_alt:g}°"),
        sources=["Astropy (IAU 2006 precession / nutation)", "NASA Exoplanet Archive coordinates"],
        target=name,
        extra={"site": s, "date": day.isoformat(), "min_alt": min_alt, "night": night,
               "transit": {"time": _hm(times[i_max]), "alt": round(float(alt[i_max]), 1)},
               "observable_hours": obs_hours, "monthly": monthly, "best_month": best,
               "max_alt_at_transit_ever": round(90 - abs(s["lat"] - doc["dec"]), 1)},
        summary=summary,
    )
    res.ui_actions.append({"type": "visibility", "target": name, "site": s["name"], "date": day.isoformat(),
                           "min_alt": min_alt, "curve": curve, "windows": windows, "monthly": monthly, "night": night})
    return res
