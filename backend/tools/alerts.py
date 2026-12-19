"""search_alerts: cone search on ZTF alerts around the target (设计 3.6, 4.4; 需求 4)."""
from backend.agent.state import Session
from backend.astro import arcmin_to_meters, meters_to_arcsec
from backend.config import DS_ALERTS
from backend.es.client import es
from backend.tools.base import ToolError, ToolResult
from backend.tools.resolve import resolve

DEFAULT_RADIUS_ARCMIN = 3.0

SCHEMA = {
    "type": "function",
    "function": {
        "name": "search_alerts",
        "description": (
            "以目标的天球坐标为中心，按角半径（角分，天空中的角距离，不是到地球的距离）检索 ZTF 公开告警"
            "（变源/瞬变候选），用于判断视场是否有污染源。target 省略时使用当前目标；"
            f"radius_arcmin 默认 {DEFAULT_RADIUS_ARCMIN:g}。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "target": {"type": "string"},
                "radius_arcmin": {"type": "number", "description": "角半径，默认 3，上限 60"},
                "time_from": {"type": "string", "description": "ISO 日期，如 2023-01-01"},
                "time_to": {"type": "string"},
                "event_type": {"type": "string", "description": "broker 分类，如 SN、VS、asteroid"},
                "size": {"type": "integer", "description": "默认 10，上限 25"},
            },
        },
    },
}


def search_alerts(session: Session, args: dict) -> ToolResult:
    radius = args.get("radius_arcmin")
    radius = DEFAULT_RADIUS_ARCMIN if radius is None else radius
    if not isinstance(radius, (int, float)) or not 0 < radius <= 60:
        raise ToolError("radius_arcmin 需在 (0, 60] 之间")
    size = args.get("size") or 10
    if not isinstance(size, int) or not 1 <= size <= 25:
        raise ToolError("size 需在 1–25 之间")
    doc = resolve(session, args.get("target"), allow_host=True)
    center = doc["sky_pos"]
    from backend.astro import norm_name
    asked = args.get("target") or ""
    center_label = (f"宿主星 {doc['hostname']}（与其行星同一天区位置）"
                    if asked and norm_name(asked) == norm_name(doc["hostname"]) else doc["pl_name"])
    meters = arcmin_to_meters(radius)

    filters: list[dict] = [{"geo_distance": {"distance": f"{meters:.1f}m", "sky_pos": center}}]
    trange = {k: v for k, v in (("gte", args.get("time_from")), ("lte", args.get("time_to"))) if v}
    if trange:
        filters.append({"range": {"@timestamp": trange}})
    if args.get("event_type"):
        filters.append({"term": {"event_type": args["event_type"]}})
    body = {
        "query": {"bool": {"filter": filters}},
        "sort": [{"_geo_distance": {"sky_pos": center, "order": "asc", "unit": "m",
                                    "distance_type": "arc"}}],
        "size": size,
        "track_total_hits": True,
        "aggs": {
            "by_year": {"date_histogram": {"field": "@timestamp", "calendar_interval": "year", "format": "yyyy",
                                           "min_doc_count": 1}},
            "by_type": {"terms": {"field": "event_type", "size": 10, "missing": "未分类"}},
            "objects": {"cardinality": {"field": "object_id"}},
        },
    }
    r = es().search(index=DS_ALERTS, **body)
    total = r["hits"]["total"]["value"]
    hits = []
    for h in r["hits"]["hits"]:
        s = h["_source"]
        hits.append({
            "time": s["@timestamp"], "object_id": s["object_id"], "candidate_id": s.get("candidate_id"),
            "ra": s["ra"], "dec": s["dec"], "sep_arcsec": round(meters_to_arcsec(h["sort"][0]), 1),
            "mag": s.get("mag"), "band": s.get("band"), "event_type": s.get("event_type"),
            "quality_score": s.get("quality_score"), "source_url": s.get("source_url"),
        })
    aggs = r["aggregations"]
    by_year = {b["key_as_string"]: b["doc_count"] for b in aggs["by_year"]["buckets"]}
    by_type = {b["key"]: b["doc_count"] for b in aggs["by_type"]["buckets"]}
    trange_txt = f"{trange.get('gte', '数据起始')} 至 {trange.get('lte', '数据截止')}" if trange else "全部已导入时段"
    data_span = es().search(index=DS_ALERTS, size=0, aggs={"min": {"min": {"field": "@timestamp"}},
                                                           "max": {"max": {"field": "@timestamp"}}})
    span = data_span["aggregations"]
    span_txt = f"{(span['min'].get('value_as_string') or '?')[:10]} ~ {(span['max'].get('value_as_string') or '?')[:10]}"
    searched = (
        f"{DS_ALERTS}（ZTF 公开告警，经 ALeRCE；已导入数据时段 {span_txt}），"
        f"中心 {center_label}（RA {doc['ra']:.4f}°, Dec {doc['dec']:.4f}°），"
        f"角半径 {radius:g} 角分，时间范围 {trange_txt}"
        + (f"，类型 {args['event_type']}" if args.get("event_type") else "")
    )
    from ingest.alerts import RADIUS_ARCSEC
    ingest_arcmin = RADIUS_ARCSEC / 60
    if radius > ingest_arcmin:
        searched += (f"；注意：告警数据只导入了演示目标周边 {ingest_arcmin:g} 角分以内，"
                     f"{ingest_arcmin:g}–{radius:g} 角分之间没有导入数据，不能据此判断那部分天区")
    if doc["dec"] < -31:
        searched += "；注意：该目标赤纬低于 ZTF 巡天覆盖的南限（约 −31°），ZTF 基本观测不到此天区"
    res = ToolResult(
        tool="search_alerts",
        status="ok" if total else "empty",
        total=total,
        hits=hits,
        searched=searched,
        query={"index": DS_ALERTS, **body},
        sources=["ZTF public alerts via ALeRCE"],
        took_ms=r["took"],
        target=doc["pl_name"],
        extra={"radius_arcmin": radius, "center": {"ra": doc["ra"], "dec": doc["dec"]},
               "by_year": by_year, "by_type": by_type, "distinct_objects": aggs["objects"]["value"]},
        summary=f"{doc['pl_name']} 周边 {radius:g}′ 内告警 {total} 条（{aggs['objects']['value']} 个天体），按年 {by_year}",
    )
    # For the sky image overlay only (not sent to the model): one marker per object in the cone.
    objs = es().search(index=DS_ALERTS, query=body["query"], size=500, collapse={"field": "object_id"},
                       source=["object_id", "ra", "dec", "event_type"], sort=body["sort"])
    markers = [{"object_id": h["_source"]["object_id"], "ra": h["_source"]["ra"], "dec": h["_source"]["dec"],
                "event_type": h["_source"].get("event_type")} for h in objs["hits"]["hits"]]
    res.ui_actions.append({"type": "alerts", "target": doc["pl_name"], "center": {"ra": doc["ra"], "dec": doc["dec"]},
                           "radius_arcmin": radius, "objects": markers})
    return res
