"""search_literature: keyword + kNN fused with RRF (设计 4.3; 需求 3)."""
from backend.agent.state import Session
from backend.astro import norm_name
from backend.config import IDX_PAPERS
from backend.es.client import es
from backend.llm import embed
from backend.tools.base import ToolError, ToolResult
from backend.tools.resolve import resolve

SCHEMA = {
    "type": "function",
    "function": {
        "name": "search_literature",
        "description": (
            "检索与目标相关的 arXiv 论文摘要（关键词 + 向量混合检索，RRF 融合）。"
            "只能引用本工具返回的论文，并标注 arXiv 编号。target 省略时使用当前目标。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "研究主题，如“大气 宜居性 JWST”"},
                "target": {"type": "string", "description": "行星名，如 TRAPPIST-1 e；省略=当前目标"},
                "size": {"type": "integer", "description": "默认 5，上限 10"},
                "compare": {"type": "boolean", "description": "true 时额外返回纯关键词检索结果用于对比"},
            },
            "required": ["query"],
        },
    },
}

SRC = ["arxiv_id", "title", "published", "url", "authors"]
_rrf_supported: bool | None = None  # learned at runtime; falls back to app-side fusion


def _brief(h: dict) -> dict:
    s = h["_source"]
    return {"arxiv_id": s["arxiv_id"], "title": s["title"], "year": (s.get("published") or "")[:4],
            "url": s["url"], "first_author": (s.get("authors") or [""])[0]}


def _app_rrf(lists: list[list[dict]], size: int, k: int = 60) -> list[dict]:
    score: dict[str, float] = {}
    keep: dict[str, dict] = {}
    for lst in lists:
        for rank, h in enumerate(lst, 1):
            score[h["_id"]] = score.get(h["_id"], 0) + 1 / (k + rank)
            keep[h["_id"]] = h
    return [keep[i] for i in sorted(score, key=score.get, reverse=True)[:size]]


def search_literature(session: Session, args: dict) -> ToolResult:
    global _rrf_supported
    text = (args.get("query") or "").strip()
    if not text:
        raise ToolError("query 不能为空")
    size = args.get("size") or 5
    if not isinstance(size, int) or not 1 <= size <= 10:
        raise ToolError("size 需在 1–10 之间")
    doc = resolve(session, args.get("target"))
    names = sorted({doc["pl_name_norm"], norm_name(doc["hostname"])})
    tfilter = {"terms": {"target_names": names}}
    # Query text includes the target name so keyword retrieval is anchored on it.
    qtext = f"{doc['pl_name']} {text}"
    kw_query = {"bool": {"must": {"multi_match": {"query": qtext, "fields": ["title^2", "abstract"]}},
                         "filter": tfilter}}
    vec = embed([qtext])[0]
    knn = {"field": "abstract_vec", "query_vector": vec, "k": 20, "num_candidates": 100, "filter": tfilter}

    fusion = "es_rrf"
    shown_query = {
        "retriever": {"rrf": {
            "retrievers": [
                {"standard": {"query": kw_query}},
                {"knn": {**knn, "query_vector": f"<{len(vec)} 维向量>"}},
            ],
            "rank_window_size": 50,
        }},
        "size": size,
    }
    took = 0
    if _rrf_supported is not False:
        try:
            r = es().search(index=IDX_PAPERS, retriever={"rrf": {
                "retrievers": [{"standard": {"query": kw_query}}, {"knn": knn}],
                "rank_window_size": 50,
            }}, size=size, source=SRC)
            hybrid = r["hits"]["hits"]
            took += r["took"]
            _rrf_supported = True
        except Exception as e:
            if "license" not in str(e).lower() and "rrf" not in str(e).lower():
                raise
            _rrf_supported = False
    if _rrf_supported is False:
        fusion = "app_rrf"
        a = es().search(index=IDX_PAPERS, query=kw_query, size=50, source=SRC)
        b = es().search(index=IDX_PAPERS, knn=knn, size=50, source=SRC)
        took += a["took"] + b["took"]
        hybrid = _app_rrf([a["hits"]["hits"], b["hits"]["hits"]], size)

    hits = [_brief(h) for h in hybrid]
    extra = {"fusion": fusion, "fusion_label": "ES RRF retriever" if fusion == "es_rrf" else "应用层合并（RRF 公式 1/(60+名次)）"}
    if args.get("compare"):
        kr = es().search(index=IDX_PAPERS, query=kw_query, size=5, source=SRC)
        took += kr["took"]
        kw_hits = [_brief(h) for h in kr["hits"]["hits"]]
        hy_ids = [h["arxiv_id"] for h in hits[:5]]
        kw_ids = [h["arxiv_id"] for h in kw_hits]
        extra["compare"] = {
            "keyword": kw_hits,
            "hybrid": hits[:5],
            "only_in_hybrid": [i for i in hy_ids if i not in kw_ids],
            "only_in_keyword": [i for i in kw_ids if i not in hy_ids],
            "keyword_query": {"query": kw_query, "size": 5},
        }
    corpus_n = es().count(index=IDX_PAPERS, query=tfilter)["count"]
    searched = f"papers（arXiv 摘要），target_names ∈ {names}（该范围共 {corpus_n} 篇），主题“{text}”"
    return ToolResult(
        tool="search_literature",
        status="ok" if hits else "empty",
        total=len(hits),
        hits=hits,
        searched=searched,
        query=shown_query,
        sources=["arXiv"],
        took_ms=took,
        target=doc["pl_name"],
        extra=extra,
        summary=f"{doc['pl_name']} 文献“{text}”：" + "；".join(f"arXiv:{h['arxiv_id']} {h['title'][:40]}" for h in hits[:3]),
    )
