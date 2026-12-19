"""Target name resolution against `exoplanets` (设计 6, 10)."""
import re
from functools import lru_cache

from backend.astro import norm_name
from backend.config import IDX_EXOPLANETS
from backend.es.client import es
from backend.tools.base import ToolError

BRIEF = ["pl_name", "pl_name_norm", "hostname", "dist_ly", "pl_rade", "pl_eqt", "pl_insol",
         "ra", "dec", "st_spectype", "sy_vmag", "pm_ra", "pm_dec", "source_url", "sky_pos",
         "discoverymethod", "disc_year"]


def lookup(name: str) -> dict | None:
    n = norm_name(name)
    r = es().search(index=IDX_EXOPLANETS, query={"term": {"pl_name_norm": n}}, size=1, source=BRIEF)
    hits = r["hits"]["hits"]
    return hits[0]["_source"] if hits else None


def lookup_host(name: str) -> list[dict]:
    r = es().search(index=IDX_EXOPLANETS, query={"term": {"hostname_norm": norm_name(name)}},
                    size=20, source=BRIEF, sort=[{"pl_name": "asc"}])
    return [h["_source"] for h in r["hits"]["hits"]]


def suggest(name: str, k: int = 3) -> list[str]:
    r = es().search(
        index=IDX_EXOPLANETS,
        query={"bool": {"should": [
            {"match": {"pl_name.text": {"query": name, "fuzziness": "AUTO"}}},
            {"prefix": {"pl_name_norm": norm_name(name)[:6]}},
        ]}},
        size=k, source=["pl_name"],
    )
    return [h["_source"]["pl_name"] for h in r["hits"]["hits"]]


def resolve(session, name: str | None, allow_host: bool = False) -> dict:
    """Resolve an explicit name, else the current target. Raises ToolError with a question-friendly message.
    allow_host: a host-star name is fine (alerts, light curve concern the star; its planets share its position):
    the current target is kept if it orbits that host, otherwise the host's first planet stands in."""
    if not name:
        if session.current_target_doc:
            return session.current_target_doc
        raise ToolError("没有当前目标。请先向用户确认要查询哪一颗行星（需求 2.4），不要猜测。")
    doc = lookup(name)
    if doc:
        return doc
    planets = lookup_host(name)
    if len(planets) == 1:
        return planets[0]
    if planets and allow_host:
        cur = session.current_target_doc
        if cur and norm_name(cur["hostname"]) == norm_name(planets[0]["hostname"]):
            return cur
        return planets[0]
    if planets:
        raise ToolError(f"“{name}”是宿主星，有 {len(planets)} 颗行星：{', '.join(p['pl_name'] for p in planets)}。请向用户确认是哪一颗。")
    raise ToolError(f"找不到目标“{name}”。最接近的名称：{', '.join(suggest(name)) or '无'}。请向用户确认。")


@lru_cache(maxsize=1)
def _name_patterns() -> list[tuple[re.Pattern, str]]:
    """One tolerant regex per planet name ('TRAPPIST-1 e' also matches 'trappist-1e', 'TRAPPIST 1 e')."""
    names, after = [], None
    while True:
        r = es().search(index=IDX_EXOPLANETS, size=5000, source=["pl_name"], sort=[{"pl_name": "asc"}],
                        **({"search_after": after} if after else {}))
        hits = r["hits"]["hits"]
        if not hits:
            break
        names += [h["_source"]["pl_name"] for h in hits]
        after = hits[-1]["sort"]
    pats = []
    for n in names:
        toks = [re.escape(t) for t in re.split(r"[\s\-]+", n) if t]
        pats.append((re.compile(r"(?<![A-Za-z0-9])" + r"[\s\-]*".join(toks) + r"(?![A-Za-z0-9])", re.I), n))
    pats.sort(key=lambda p: -len(p[1]))  # longest name first
    return pats


def find_mentioned(message: str) -> str | None:
    """The longest planet name explicitly written in the message, if any."""
    for pat, name in _name_patterns():
        if pat.search(message):
            return name
    return None
