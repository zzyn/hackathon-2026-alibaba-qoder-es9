"""Import arXiv abstracts for the demo targets, with embeddings. 需求 8.4.

    python -m ingest.papers
Abstracts are cached in data/cache/arxiv_*.json so re-runs don't hit arXiv; _id = arXiv id (idempotent).
"""
import json
import re
import time
import xml.etree.ElementTree as ET

import httpx
from elasticsearch.helpers import bulk

from backend.astro import norm_name
from backend.config import IDX_PAPERS, ROOT, settings
from backend.es.client import es
from backend.llm import embed
from ingest.alerts import DEFAULT_TARGETS
from backend.tools.resolve import lookup, lookup_host

API = "https://export.arxiv.org/api/query"
NS = {"a": "http://www.w3.org/2005/Atom"}
CACHE = ROOT / "data" / "cache"
MAX_PER_HOST = 200


def host_regex(host: str) -> str:
    return r"\s*[-‐ ]?\s*".join(re.escape(p) for p in re.split(r"[\s\-]+", host))


def fetch(host: str) -> list[dict]:
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"arxiv_{norm_name(host)}.json"
    if path.exists():
        return json.loads(path.read_text())
    q = f'abs:"{host}" OR ti:"{host}"'
    out, start = [], 0
    while start < MAX_PER_HOST:
        r = httpx.get(API, params={"search_query": q, "start": start, "max_results": 100,
                                   "sortBy": "relevance"}, timeout=60, follow_redirects=True)
        r.raise_for_status()
        entries = ET.fromstring(r.text).findall("a:entry", NS)
        for e in entries:
            aid = e.findtext("a:id", namespaces=NS).rsplit("/abs/", 1)[-1]
            out.append({
                "arxiv_id": re.sub(r"v\d+$", "", aid),
                "title": " ".join(e.findtext("a:title", namespaces=NS).split()),
                "abstract": " ".join(e.findtext("a:summary", namespaces=NS).split()),
                "authors": [a.findtext("a:name", namespaces=NS) for a in e.findall("a:author", NS)][:10],
                "published": e.findtext("a:published", namespaces=NS),
            })
        if len(entries) < 100:
            break
        start += 100
        time.sleep(3)  # arXiv API etiquette
    path.write_text(json.dumps(out, ensure_ascii=False))
    time.sleep(3)
    return out


def vec_cache_path():
    return CACHE / f"vec_{settings.embed_model.replace('/', '__')}_{settings.embed_dims}.json"


def cached_embed(docs: list[dict]) -> list[list[float]]:
    """Embed only papers not embedded before (vectors cached per model+dims), to save API quota."""
    path = vec_cache_path()
    cache = json.loads(path.read_text()) if path.exists() else {}
    todo = [d for d in docs if d["arxiv_id"] not in cache]
    if todo:
        for d, v in zip(todo, embed([f"{d['title']}\n{d['abstract']}" for d in todo])):
            cache[d["arxiv_id"]] = v
        path.write_text(json.dumps(cache))
    print(f"  embeddings: {len(docs) - len(todo)} cached, {len(todo)} new")
    return [cache[d["arxiv_id"]] for d in docs]


def main() -> None:
    hosts = []
    for name in DEFAULT_TARGETS:
        t = lookup(name)
        if t and t["hostname"] not in hosts:
            hosts.append(t["hostname"])
    papers: dict[str, dict] = {}
    for host in hosts:
        planets = lookup_host(host)
        hrx = host_regex(host)
        rows = fetch(host)
        kept = 0
        for p in rows:
            text = f"{p['title']} {p['abstract']}"
            if not re.search(hrx, text, re.I):
                continue
            tags = {norm_name(host)}
            for pl in planets:
                letter = pl["pl_name"].rsplit(" ", 1)[-1]
                if re.search(hrx + r"\s*[-‐ ]?\s*" + re.escape(letter) + r"\b(?!\.g\.)", text):
                    tags.add(pl["pl_name_norm"])
            doc = papers.setdefault(p["arxiv_id"], {**p, "target_names": set(),
                                                    "url": f"https://arxiv.org/abs/{p['arxiv_id']}"})
            doc["target_names"] |= tags
            kept += 1
        print(f"  {host}: fetched {len(rows)}, kept {kept}")
    docs = list(papers.values())
    vecs = cached_embed(docs)
    actions = []
    for d, v in zip(docs, vecs):
        d["target_names"] = sorted(d["target_names"])
        d["abstract_vec"] = v
        actions.append({"_index": IDX_PAPERS, "_id": d["arxiv_id"], "_source": d})
    ok, errors = bulk(es(), actions, raise_on_error=False, refresh="wait_for")
    print(f"papers={len(docs)} indexed={ok} errors={len(errors) if errors else 0} "
          f"count={es().count(index=IDX_PAPERS)['count']}")


if __name__ == "__main__":
    main()
