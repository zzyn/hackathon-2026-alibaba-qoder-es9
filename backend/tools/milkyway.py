"""show_milky_way: where the Sun (and every known exoplanet system) sits in the Milky Way.

Galactic constants are literature values (sources returned with them); the exoplanet extent is an ES
percentiles aggregation over the full catalogue.
"""
import math

from backend.agent.state import Session
from backend.config import IDX_EXOPLANETS
from backend.es.client import es
from backend.tools.base import ToolResult

LY_PER_PC = 3.26156
R0_KPC = 8.178          # Sun–Galactic-Centre distance, GRAVITY Collaboration 2019 (A&A 625, L10)
Z0_PC = 20.8            # Sun above the Galactic mid-plane, Bennett & Bovy 2019 (MNRAS 482, 1417)
VC_KMS = 229.0          # circular speed at the Sun, Eilers et al. 2019 (ApJ 871, 120)
KPC_KM = 3.0857e16
PERIOD_MYR = round(2 * math.pi * R0_KPC * KPC_KM / VC_KMS / (3.15576e7 * 1e6))  # ≈ 220 Myr
DISK_DIAMETER_LY = 100_000  # commonly quoted stellar-disc diameter (order of magnitude)

SCHEMA = {
    "type": "function",
    "function": {
        "name": "show_milky_way",
        "description": (
            "切换到银河系视图：太阳在银河系中的位置（距银心、高出银盘、公转速度与周期，均附文献来源），"
            "以及已知系外行星系统离太阳有多远（全库距离分位数）。用户问“太阳系在银河系哪里”“太阳怎么绕银河系转”时调用。"
        ),
        "parameters": {"type": "object", "properties": {}},
    },
}


def facts() -> dict:
    r = es().search(index=IDX_EXOPLANETS, size=0, aggs={
        "p": {"percentiles": {"field": "dist_ly", "percents": [50, 90, 99]}},
        "max": {"max": {"field": "dist_ly"}}, "n": {"value_count": {"field": "dist_ly"}}})
    a = r["aggregations"]
    p = a["p"]["values"]
    return {
        "sun_to_center_ly": round(R0_KPC * 1000 * LY_PER_PC, -2),
        "sun_above_plane_ly": round(Z0_PC * LY_PER_PC),
        "circular_speed_kms": VC_KMS,
        "orbital_period_myr": PERIOD_MYR,
        "disk_diameter_ly": DISK_DIAMETER_LY,
        "exoplanet_systems_with_distance": a["n"]["value"],
        "exoplanet_dist_ly_p50": round(p["50.0"]),
        "exoplanet_dist_ly_p90": round(p["90.0"]),
        "exoplanet_dist_ly_p99": round(p["99.0"]),
        "exoplanet_dist_ly_max": round(a["max"]["value"]),
        "took_ms": r["took"],
    }


def show_milky_way(session: Session, args: dict) -> ToolResult:
    f = facts()
    took = f.pop("took_ms")
    res = ToolResult(
        tool="show_milky_way",
        status="ok",
        total=f["exoplanet_systems_with_distance"],
        searched="exoplanets 全库 dist_ly 的 percentiles / max 聚合；银河系常数取自文献",
        query={"index": IDX_EXOPLANETS, "size": 0, "aggs": {"p": {"percentiles": {"field": "dist_ly", "percents": [50, 90, 99]}}}},
        sources=["GRAVITY Collaboration 2019 (R0 = 8.178 kpc)", "Bennett & Bovy 2019 (z0 = 20.8 pc)",
                 "Eilers et al. 2019 (vc = 229 km/s)", "NASA Exoplanet Archive pscomppars"],
        took_ms=took,
        extra={**f, "note": "银河系旋臂为示意模型，不是观测图；公转周期由 2πR0/vc 计算"},
        summary=(f"太阳距银心约 {f['sun_to_center_ly']:,.0f} 光年；已知系外行星系统 90% 在 {f['exoplanet_dist_ly_p90']:,} 光年内"),
    )
    res.ui_actions.append({"type": "milkyway", **f})
    return res
