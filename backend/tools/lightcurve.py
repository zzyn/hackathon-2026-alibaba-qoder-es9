"""analyze_lightcurve: robust outlier search on a host star's light curve with ES|QL (设计 4.6; 需求 11).

Step 1 (ES|QL): per sector, over high-quality points only (quality == 0): median and median absolute deviation.
Step 2 (ES|QL): points whose deviation from the median exceeds `threshold_mad` × MAD.
Then contiguous outliers are grouped into episodes in Python. Results are *statistical anomaly candidates*:
the tool never labels them flares or transits (需求 11.3).
"""
from datetime import datetime

from backend.agent.state import Session
from backend.config import IDX_LIGHTCURVES
from backend.es.client import es
from backend.tools.base import ToolError, ToolResult
from backend.tools.resolve import resolve

SCHEMA = {
    "type": "function",
    "function": {
        "name": "analyze_lightcurve",
        "description": (
            "分析目标宿主星的光变曲线（K2、ZTF 等已导入数据）：只用高质量观测点，按中位数和绝对中位差（MAD）"
            "找出偏离超过阈值的增亮或变暗时段。结果只能称为“统计异常候选”，不得直接说成耀斑或凌星。"
            "target 省略时使用当前目标。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "target": {"type": "string", "description": "行星名或宿主星名；省略=当前目标"},
                "threshold_mad": {"type": "number", "description": "偏离阈值（MAD 的倍数），默认 5，范围 3–20"},
                "sector": {"type": "string", "description": "只分析某些数据段，按前缀匹配：K2（=K2-C12）、ZTF（三个波段）、ZTF-zr；省略=全部"},
            },
        },
    },
}

Q_STATS = """FROM lightcurves
| WHERE target == ? AND quality == 0{sector}
| STATS n = COUNT(*), med = MEDIAN(flux), mad = MEDIAN_ABSOLUTE_DEVIATION(flux),
        t0 = MIN(@timestamp), t1 = MAX(@timestamp) BY sector
| SORT sector
| LIMIT 100"""
Q_OUTLIERS = """FROM lightcurves
| WHERE target == ? AND sector == ? AND quality == 0
| EVAL dev = (flux - ?) / ?
| WHERE ABS(dev) > ?
| KEEP @timestamp, flux, dev
| SORT @timestamp
| LIMIT 2000"""
Q_SERIES = """FROM lightcurves
| WHERE target == ? AND quality == 0{sector}
| KEEP @timestamp, sector, flux
| SORT @timestamp
| LIMIT 10000"""


def _ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _rows(resp) -> list[dict]:
    cols = [c["name"] for c in resp["columns"]]
    return [dict(zip(cols, v)) for v in resp["values"]]


def episodes(points: list[dict], cadence_min: float | None) -> list[dict]:
    """Group time-sorted outlier points: a gap > max(3 cadences, 1 h) (or > 1 day without a cadence) starts a new episode."""
    gap_h = max(3 * cadence_min / 60, 1.0) if cadence_min else 24.0
    eps: list[dict] = []
    for p in points:
        t = _ts(p["@timestamp"])
        sign = "增亮" if p["dev"] > 0 else "变暗"
        e = eps[-1] if eps else None
        if e and e["direction"] == sign and (t - e["_t1"]).total_seconds() / 3600 <= gap_h:
            e["_t1"] = t
            e["end"] = p["@timestamp"]
            e["n_points"] += 1
            if abs(p["dev"]) > abs(e["peak_dev_mad"]):
                e["peak_dev_mad"], e["peak_time"] = round(p["dev"], 1), p["@timestamp"]
        else:
            eps.append({"start": p["@timestamp"], "end": p["@timestamp"], "_t1": t, "n_points": 1,
                        "direction": sign, "peak_dev_mad": round(p["dev"], 1), "peak_time": p["@timestamp"]})
    for e in eps:
        e.pop("_t1")
        e["duration_h"] = round((_ts(e["end"]) - _ts(e["start"])).total_seconds() / 3600, 2)
    return eps


def analyze_lightcurve(session: Session, args: dict) -> ToolResult:
    thr = args.get("threshold_mad", 5)
    if not isinstance(thr, (int, float)) or not 3 <= thr <= 20:
        raise ToolError("threshold_mad 需在 3–20 之间")
    doc = resolve(session, args.get("target"), allow_host=True)
    host = doc["hostname"]
    sector = (args.get("sector") or "").strip()
    chosen: list[str] = []
    if sector:
        have = [b["key"] for b in es().search(index=IDX_LIGHTCURVES, size=0, query={"term": {"target": host}},
                aggs={"s": {"terms": {"field": "sector", "size": 50}}})["aggregations"]["s"]["buckets"]]
        chosen = [x for x in have if x.lower().startswith(sector.lower())]
        if have and not chosen:
            raise ToolError(f"{host} 没有数据段“{sector}”，可选：{', '.join(have)}")
    sec_clause = (" AND sector IN (" + ", ".join("?" * len(chosen)) + ")") if chosen else ""
    params = [host] + chosen

    r1 = es().esql.query(query=Q_STATS.format(sector=sec_clause), params=params)
    took = r1.get("took", 0)
    stats = _rows(r1)
    available = sorted({b["key"] for b in es().search(index=IDX_LIGHTCURVES, size=0, aggs={
        "t": {"terms": {"field": "target", "size": 100}}})["aggregations"]["t"]["buckets"]}, key=str) if not stats else []
    if not stats:
        return ToolResult(
            tool="analyze_lightcurve", status="empty", target=doc["pl_name"],
            searched=(f"lightcurves（时序索引），宿主星 {host}{'，数据段 ' + sector if sector else ''}："
                      f"没有该目标的光变数据。已导入光变数据的目标：{', '.join(map(str, available[:20])) or '无'}"),
            query={"esql": Q_STATS.format(sector=sec_clause), "params": params}, took_ms=took,
            sources=["lightcurves 索引"], summary=f"{host} 无光变数据",
        )

    meta: dict = {}
    cad: dict = {}
    # cadence & units per sector (one cheap ES query)
    m = es().search(index=IDX_LIGHTCURVES, size=0, query={"term": {"target": host}}, aggs={"s": {
        "terms": {"field": "sector"}, "aggs": {"h": {"top_hits": {"size": 1, "_source": [
            "cadence_min", "flux_unit", "mission", "source_url"]}}}}})
    for b in m["aggregations"]["s"]["buckets"]:
        meta[b["key"]] = b["h"]["hits"]["hits"][0]["_source"]
        cad[b["key"]] = b["doc_count"]

    sectors, all_eps, queries = [], [], [{"step": 1, "esql": Q_STATS.format(sector=sec_clause), "params": params}]
    for s in stats:
        sec, mad = s["sector"], s["mad"]
        info = meta.get(sec, {})
        item = {"sector": sec, "mission": info.get("mission"), "n_quality0": s["n"], "n_total": cad.get(sec),
                "excluded_low_quality": (cad.get(sec) or 0) - s["n"], "median_flux": round(s["med"], 4),
                "mad": round(mad, 5), "mad_pct_of_median": round(100 * mad / s["med"], 3) if s["med"] else None,
                "span": [s["t0"], s["t1"]], "flux_unit": info.get("flux_unit"), "source_url": info.get("source_url")}
        # Data-driven caveat on what this segment can and cannot detect (avoid "no candidate = no activity").
        span_d = (_ts(s["t1"]) - _ts(s["t0"])).total_seconds() / 86400
        if info.get("cadence_min"):
            item["sampling_note"] = f"连续观测约 {span_d:.0f} 天，采样间隔约 {info['cadence_min']:.0f} 分钟，可分辨小时量级的短时变化"
        elif s["n"] > 1:
            gap = span_d / (s["n"] - 1)
            item["sampling_note"] = (f"稀疏采样：{span_d:.0f} 天内 {s['n']} 个点（平均间隔约 {gap:.0f} 天），对小时量级的短时事件基本不敏感；"
                                     "此段无候选不能说明该时期没有短时变化")
        if not mad:
            item["note"] = "MAD 为 0，无法判定偏离"
            sectors.append(item)
            continue
        p2 = [host, sec, s["med"], mad, float(thr)]
        r2 = es().esql.query(query=Q_OUTLIERS, params=p2)
        took += r2.get("took", 0)
        queries.append({"step": 2, "sector": sec, "esql": Q_OUTLIERS, "params": p2})
        eps = episodes(_rows(r2), info.get("cadence_min"))
        for e in eps:
            e["sector"] = sec
        item["outlier_points"] = len(r2["values"])
        item["episodes"] = len(eps)
        item["brightening"] = sum(e["direction"] == "增亮" for e in eps)
        item["dimming"] = sum(e["direction"] == "变暗" for e in eps)
        sectors.append(item)
        all_eps += eps

    top = sorted(all_eps, key=lambda e: -abs(e["peak_dev_mad"]))[:10]
    total = len(all_eps)
    series = _rows(es().esql.query(query=Q_SERIES.format(sector=sec_clause), params=params))
    med = {s["sector"]: s["med"] for s in stats}
    curve = [{"t": p["@timestamp"], "s": p["sector"], "f": round(p["flux"] / med[p["sector"]], 5)}
             for p in series if med.get(p["sector"])]
    srcs = sorted({f"{m.get('mission')}" for m in meta.values() if m.get("mission")})
    res = ToolResult(
        tool="analyze_lightcurve",
        status="ok",
        total=total,
        hits=top,
        searched=(f"lightcurves（时序索引），宿主星 {host}，数据段 {', '.join(s['sector'] for s in stats)}；"
                  f"只用 quality == 0 的观测点；阈值 {thr:g} × MAD（ES|QL MEDIAN / MEDIAN_ABSOLUTE_DEVIATION，近似值）"),
        query=queries,
        sources=[f"{x} 光变曲线" for x in srcs],
        took_ms=took,
        target=doc["pl_name"],
        extra={"host": host, "threshold_mad": thr, "sectors": sectors,
               "label": "统计异常候选（未经人工核验，不等同于耀斑、凌星或其他物理事件）"},
        summary=(f"{host} 光变：{'; '.join(f'{s['sector']} {s.get('episodes', 0)} 个候选时段' for s in sectors)}"
                 f"（阈值 {thr:g}×MAD）"),
    )
    res.ui_actions.append({"type": "lightcurve", "target": doc["pl_name"], "host": host, "threshold_mad": thr,
                           "sectors": sectors, "episodes": all_eps, "curve": curve})
    return res
