"""search_targets (设计 4.2; 需求 1, 2.1, 2.2)."""
from backend.agent.state import Session
from backend.astro import norm_name
from backend.config import IDX_EXOPLANETS
from backend.es.client import es
from backend.tools.base import ToolError, ToolResult
from backend.tools.resolve import BRIEF

EARTH_EQT_K = 255.0
SORTS = ("distance", "eqt_near_earth", "radius_near_earth")
SORT_LABEL = {
    "distance": "按距离由近到远",
    "eqt_near_earth": f"按平衡温度与地球（{EARTH_EQT_K:.0f} K）的差值由小到大",
    "radius_near_earth": "按半径与地球（1 R⊕）的差值由小到大",
}
FIELD_LABEL = {"dist_ly": "距离", "pl_rade": "半径", "pl_eqt": "平衡温度"}
METHODS = ["Transit", "Radial Velocity", "Microlensing", "Imaging", "Transit Timing Variations",
           "Eclipse Timing Variations", "Astrometry", "Orbital Brightness Modulation", "Pulsar Timing",
           "Pulsation Timing Variations", "Disk Kinematics"]
GROUPS = {  # group_by -> (field, label, aggregation)
    "method": ("discoverymethod", "发现方法", {"terms": {"field": "discoverymethod", "size": 20}}),
    "year": ("disc_year", "发现年份", {"histogram": {"field": "disc_year", "interval": 1, "min_doc_count": 1}}),
    "host": ("hostname", "宿主星（行星数最多）", {"terms": {"field": "hostname", "size": 15}}),
    "distance": ("dist_ly", "距离（光年）", {"range": {"field": "dist_ly", "ranges": [
        {"to": 10}, {"from": 10, "to": 25}, {"from": 25, "to": 50}, {"from": 50, "to": 100},
        {"from": 100, "to": 200}, {"from": 200, "to": 500}, {"from": 500, "to": 1000}, {"from": 1000}]}}),
    "radius": ("pl_rade", "半径（地球半径）", {"range": {"field": "pl_rade", "ranges": [
        {"to": 0.8}, {"from": 0.8, "to": 1.25}, {"from": 1.25, "to": 2}, {"from": 2, "to": 4},
        {"from": 4, "to": 10}, {"from": 10}]}}),
    "temperature": ("pl_eqt", "平衡温度（K）", {"range": {"field": "pl_eqt", "ranges": [
        {"to": 200}, {"from": 200, "to": 300}, {"from": 300, "to": 500}, {"from": 500, "to": 1000},
        {"from": 1000, "to": 2000}, {"from": 2000}]}}),
}

SCHEMA = {
    "type": "function",
    "function": {
        "name": "search_targets",
        "description": (
            "在 NASA Exoplanet Archive 全量行星表（pscomppars）中筛选、查找或统计系外行星。"
            "按距离、半径、平衡温度、发现方法、发现年份筛选；查具体行星或对比几颗行星用 names（行星全名列表）；"
            "查一个系统有哪些行星用 hostname。要统计分布（按发现方法、年份、宿主星、距离段、半径段、温度段）"
            "用 group_by，统计覆盖全部命中而不只是返回的前几条。"
            "用户只修改部分条件（如“缩小到 50 光年”“改成按温度排序”）时必须设 refine=true 并只传变化的字段，"
            "后端会自动保留其余条件。用户说“大小接近地球”但没给数值时，传 rade_min=0.8, rade_max=1.5。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "refine": {"type": "boolean", "description": "true=在当前条件上修改；false=全新检索"},
                "dist_ly_max": {"type": "number", "description": "距离上限，单位光年"},
                "rade_min": {"type": "number", "description": "半径下限（地球半径）"},
                "rade_max": {"type": "number", "description": "半径上限（地球半径）"},
                "eqt_min": {"type": "number", "description": "平衡温度下限（K）"},
                "eqt_max": {"type": "number", "description": "平衡温度上限（K）"},
                "names": {"type": "array", "items": {"type": "string"},
                          "description": "行星全名列表，如 [\"TRAPPIST-1 e\", \"TOI-700 d\"]，最多 10 个"},
                "hostname": {"type": "string", "description": "宿主星名，如 TRAPPIST-1，返回该系统的行星"},
                "method": {"type": "string", "enum": METHODS,
                           "description": "发现方法：凌星法=Transit，视向速度法=Radial Velocity，微引力透镜=Microlensing，直接成像=Imaging"},
                "year_min": {"type": "integer", "description": "发现年份下限（含）"},
                "year_max": {"type": "integer", "description": "发现年份上限（含）"},
                "group_by": {"type": "string", "enum": list(GROUPS), "description": "对全部命中做分组统计"},
                "sort_by": {"type": "string", "enum": list(SORTS)},
                "size": {"type": "integer", "description": "返回条数，默认 10，上限 25"},
            },
            "required": ["refine"],
        },
    },
}


def _ranges(f: dict) -> dict[str, dict]:
    """field -> range clause, for the fields that take part in filtering."""
    r: dict[str, dict] = {}
    if f.get("dist_ly_max") is not None:
        r["dist_ly"] = {"lte": f["dist_ly_max"]}
    rade = {k: v for k, v in (("gte", f.get("rade_min")), ("lte", f.get("rade_max"))) if v is not None}
    if rade:
        r["pl_rade"] = rade
    eqt = {k: v for k, v in (("gte", f.get("eqt_min")), ("lte", f.get("eqt_max"))) if v is not None}
    if eqt:
        r["pl_eqt"] = eqt
    return r


def _fixed(f: dict) -> list[dict]:
    """Non-range filters: names, host, discovery method, discovery years."""
    out: list[dict] = []
    if f.get("names"):
        out.append({"terms": {"pl_name_norm": [norm_name(n) for n in f["names"]]}})
    if f.get("hostname"):
        out.append({"term": {"hostname_norm": norm_name(f["hostname"])}})
    if f.get("method"):
        out.append({"term": {"discoverymethod": f["method"]}})
    years = {k: v for k, v in (("gte", f.get("year_min")), ("lte", f.get("year_max"))) if v is not None}
    if years:
        out.append({"range": {"disc_year": years}})
    return out


def _sort(sort_by: str) -> list:
    if sort_by == "distance":
        return [{"dist_ly": {"order": "asc", "missing": "_last"}}, {"pl_name": "asc"}]
    fld, ref = ("pl_eqt", EARTH_EQT_K) if sort_by == "eqt_near_earth" else ("pl_rade", 1.0)
    return [
        {"_script": {
            "type": "number", "order": "asc",
            "script": {
                "source": f"doc['{fld}'].size()==0 ? 1e9 : Math.abs(doc['{fld}'].value - params.ref)",
                "params": {"ref": ref},
            },
        }},
        {"dist_ly": "asc"},
    ]


def _validate(f: dict, size, group_by=None) -> int:
    for k in ("dist_ly_max", "rade_min", "rade_max", "eqt_min", "eqt_max"):
        v = f.get(k)
        if v is not None and (not isinstance(v, (int, float)) or v < 0):
            raise ToolError(f"{k} 必须是非负数字，收到 {v!r}")
    if f.get("rade_min") is not None and f.get("rade_max") is not None and f["rade_min"] > f["rade_max"]:
        raise ToolError("rade_min 大于 rade_max")
    if f.get("eqt_min") is not None and f.get("eqt_max") is not None and f["eqt_min"] > f["eqt_max"]:
        raise ToolError("eqt_min 大于 eqt_max")
    if f.get("sort_by") not in SORTS:
        raise ToolError(f"sort_by 只能是 {SORTS}")
    names = f.get("names")
    if names is not None and (not isinstance(names, list) or not 1 <= len(names) <= 10
                              or not all(isinstance(n, str) and n.strip() for n in names)):
        raise ToolError("names 需为 1–10 个行星全名")
    if f.get("method") is not None and f["method"] not in METHODS:
        raise ToolError(f"method 只能是 {METHODS}")
    for k in ("year_min", "year_max"):
        if f.get(k) is not None and (not isinstance(f[k], int) or not 1900 <= f[k] <= 2100):
            raise ToolError(f"{k} 需为 1900–2100 的整数年份")
    if group_by is not None and group_by not in GROUPS:
        raise ToolError(f"group_by 只能是 {list(GROUPS)}")
    if not _ranges(f) and not _fixed(f) and group_by is None:
        raise ToolError("至少需要一个条件（距离、半径、温度、行星名、宿主星、发现方法或年份），或指定 group_by 统计")
    size = 10 if size is None else size
    if not isinstance(size, int) or not 1 <= size <= 25:
        raise ToolError("size 需在 1–25 之间")
    return size


def describe(f: dict) -> str:
    parts = []
    if f.get("dist_ly_max") is not None:
        parts.append(f"dist_ly ≤ {f['dist_ly_max']}")
    if f.get("rade_min") is not None or f.get("rade_max") is not None:
        parts.append(f"pl_rade {f.get('rade_min', '-∞')}–{f.get('rade_max', '∞')} R⊕")
    if f.get("eqt_min") is not None or f.get("eqt_max") is not None:
        parts.append(f"pl_eqt {f.get('eqt_min', '-∞')}–{f.get('eqt_max', '∞')} K")
    if f.get("names"):
        parts.append("行星 " + "、".join(f["names"]))
    if f.get("hostname"):
        parts.append(f"宿主星 {f['hostname']}")
    if f.get("method"):
        parts.append(f"发现方法 {f['method']}")
    if f.get("year_min") is not None or f.get("year_max") is not None:
        parts.append(f"发现年份 {f.get('year_min', '…')}–{f.get('year_max', '…')}")
    return "exoplanets（NASA pscomppars 全量），" + ("，".join(parts) or "全部行星")


def search_targets(session: Session, args: dict) -> ToolResult:
    refine = bool(args.get("refine"))
    merged, diff = session.merge_filters(args, refine)
    group_by = args.get("group_by")
    size = _validate(merged, args.get("size"), group_by)
    ranges = _ranges(merged)
    fixed = _fixed(merged)

    query = {"bool": {"filter": [{"range": {fld: rng}} for fld, rng in ranges.items()] + fixed}}
    body = {"query": query, "sort": _sort(merged["sort_by"]), "size": size, "track_total_hits": True,
            "_source": BRIEF}
    if group_by:
        gfield, _, agg = GROUPS[group_by]
        body["aggs"] = {"groups": agg, "group_missing": {"missing": {"field": gfield}}}
    r = es().search(index=IDX_EXOPLANETS, **body)

    # Missing-value accounting (需求 1.3): docs that satisfy every *present* filtered field but lack ≥1 of them.
    def present_or_missing(fld, rng):
        return {"bool": {"should": [{"range": {fld: rng}}, {"bool": {"must_not": {"exists": {"field": fld}}}}],
                         "minimum_should_match": 1}}

    any_missing = {"bool": {"should": [{"bool": {"must_not": {"exists": {"field": fld}}}} for fld in ranges],
                            "minimum_should_match": 1}}
    msearch = []
    missing_q = {"bool": {"filter": [present_or_missing(f, g) for f, g in ranges.items()] + [any_missing] + fixed}}
    msearch += [{"index": IDX_EXOPLANETS}, {"query": missing_q, "size": 0, "track_total_hits": True}]
    for fld in ranges:
        q = {"bool": {"filter": [present_or_missing(f, g) for f, g in ranges.items() if f != fld]
                      + [{"bool": {"must_not": {"exists": {"field": fld}}}}] + fixed}}
        msearch += [{"index": IDX_EXOPLANETS}, {"query": q, "size": 0, "track_total_hits": True}]
    excluded, by_field = 0, {}
    if ranges:  # without range filters nothing can be excluded for a missing value
        mr = es().msearch(searches=msearch)["responses"]
        excluded = mr[0]["hits"]["total"]["value"]
        by_field = {FIELD_LABEL[f]: resp["hits"]["total"]["value"] for f, resp in zip(ranges, mr[1:])}

    groups = None
    if group_by:
        gfield, glabel, _ = GROUPS[group_by]
        buckets = []
        for b in r["aggregations"]["groups"]["buckets"]:
            if group_by in ("distance", "radius", "temperature"):
                lo, hi = b.get("from"), b.get("to")
                key = f"{lo:g}–{hi:g}" if lo is not None and hi is not None else (f"< {hi:g}" if hi is not None else f"≥ {lo:g}")
            elif group_by == "year":
                key = str(int(b["key"]))
            else:
                key = b["key"]
            buckets.append({"key": key, "count": b["doc_count"]})
        groups = {"by": group_by, "label": glabel, "buckets": buckets,
                  "missing": r["aggregations"]["group_missing"]["doc_count"],
                  "note": "统计覆盖全部命中" + ("（宿主星只列行星数最多的 15 个）" if group_by == "host" else "")}

    total = r["hits"]["total"]["value"]
    hits = []
    for h in r["hits"]["hits"]:
        s = h["_source"]
        hits.append({
            "pl_name": s["pl_name"], "hostname": s["hostname"],
            "dist_ly": s.get("dist_ly"), "pl_rade": s.get("pl_rade"), "pl_eqt": s.get("pl_eqt"),
            "pl_insol": s.get("pl_insol"), "st_spectype": s.get("st_spectype"),
            "ra": s["ra"], "dec": s["dec"], "source_url": s["source_url"],
            "discoverymethod": s.get("discoverymethod"), "disc_year": s.get("disc_year"),
        })
    not_found = []
    if merged.get("names"):
        got = {norm_name(h["pl_name"]) for h in hits}
        not_found = [n for n in merged["names"] if norm_name(n) not in got]

    prev_candidates = session.candidates
    session.active_filters = merged
    session.candidates = [h["pl_name"] for h in hits]

    res = ToolResult(
        tool="search_targets",
        status="ok" if total else "empty",
        total=total,
        hits=hits,
        searched=describe(merged),
        query={"index": IDX_EXOPLANETS, **body},
        sources=["NASA Exoplanet Archive pscomppars"],
        took_ms=r["took"],
        extra={
            "active_filters": merged,
            "filter_diff": diff,
            "excluded_missing": excluded,
            "excluded_missing_by_field": by_field,
            "sort_label": SORT_LABEL[merged["sort_by"]],
            "returned": len(hits),
            **({"groups": groups} if groups else {}),
            **({"names_not_found": not_found} if not_found else {}),
        },
        summary=(f"{describe(merged)}；共 {total} 颗，{SORT_LABEL[merged['sort_by']]}；因字段缺失排除 {excluded} 颗"
                 + (f"；按{groups['label']}统计：" + "，".join(f"{b['key']} {b['count']}" for b in groups['buckets'][:8])
                    if groups else "")),
    )
    res.ui_actions.append({
        "type": "highlight",
        "targets": hits,
        "dimmed": [n for n in prev_candidates if n not in session.candidates],
        "radius_ly": merged.get("dist_ly_max"),  # drives the search-radius sweep in the 3D map
    })
    return res
