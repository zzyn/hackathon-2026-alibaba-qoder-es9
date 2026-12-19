"""Unified tool result, validation, timeout, trace (设计 4.1; 需求 7.1, 7.3, N3)."""
import asyncio
import copy
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from backend.agent.state import Evidence, Session
from backend.config import DS_TRACE, settings
from backend.es.client import es


RECORD_KEYS = ("pl_name", "hostname", "dist_ly", "pl_rade", "pl_eqt", "source_url",          # targets
               "arxiv_id", "title", "year", "url",                                             # literature
               "time", "object_id", "sep_arcsec", "mag", "band", "event_type",                 # alerts
               "sector", "start", "end", "direction", "peak_dev_mad", "duration_h",             # light curve
               "hours", "best_alt", "min_airmass")                                            # visibility windows


def compact_records(hits: list[dict], limit: int = 10) -> list[dict]:
    return [{k: h[k] for k in RECORD_KEYS if k in h and h[k] is not None} for h in hits[:limit]]


class ToolError(Exception):
    """Invalid arguments or unresolvable target: message is returned to the model."""


@dataclass
class ToolResult:
    tool: str
    status: str = "ok"  # ok | empty | error | pending_confirmation
    total: int = 0
    hits: list[dict] = field(default_factory=list)
    searched: str = ""
    query: Any = None
    sources: list[str] = field(default_factory=list)
    took_ms: int = 0
    mode: str = "live"
    evidence_id: str | None = None
    target: str | None = None
    error: str | None = None
    extra: dict = field(default_factory=dict)  # tool-specific: excluded_missing, filter_diff, compare, draft…
    ui_actions: list[dict] = field(default_factory=list)
    summary: str = ""

    def to_event(self) -> dict:
        d = asdict(self)
        d.pop("ui_actions")
        d.update(d.pop("extra"))
        return d

    def for_model(self) -> dict:
        """Trimmed version for the LLM: no raw query, no vectors (设计 4.1)."""
        d = {
            "evidence_id": self.evidence_id,
            "tool": self.tool,
            "status": self.status,
            "total": self.total,
            "searched": self.searched,
            "sources": self.sources,
            "hits": self.hits,
        }
        if self.target:
            d["target"] = self.target
        if self.error:
            d["error"] = self.error
        for k, v in self.extra.items():
            if k not in ("compare", "keyword_hits"):
                d[k] = v
        return d


def iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def write_trace(session: Session, tool: str, args: dict, total: int, took_ms: int, status: str, mode: str) -> None:
    try:
        es().index(
            index=DS_TRACE,
            op_type="create",
            document={
                "@timestamp": iso_now(),
                "event": {"dataset": "starwarp.trace"},
                "session_id": session.session_id,
                "turn": session.turn,
                "tool": tool,
                "args": {k: str(v) for k, v in (args or {}).items()},
                "total": total,
                "took_ms": took_ms,
                "status": status,
                "mode": mode,
            },
        )
    except Exception as e:  # trace must never break the conversation
        print(f"[trace] write failed: {e}")


async def run_tool(
    fn: Callable[[Session, dict], ToolResult], session: Session, name: str, args: dict
) -> ToolResult:
    t0 = time.perf_counter()
    try:
        res = await asyncio.wait_for(asyncio.to_thread(fn, session, args), timeout=settings.tool_timeout_s)
    except ToolError as e:
        res = ToolResult(tool=name, status="error", error=f"参数错误：{e}")
    except asyncio.TimeoutError:
        res = ToolResult(tool=name, status="error", error=f"工具调用超过 {settings.tool_timeout_s:.0f} 秒，已中止")
    except Exception as e:
        res = ToolResult(tool=name, status="error", error=f"查询失败：{type(e).__name__}: {e}")
    if not res.took_ms:
        res.took_ms = int((time.perf_counter() - t0) * 1000)
    # Switch current target *before* recording evidence, so a switch never wipes this call's evidence (设计 6).
    from backend.tools.resolve import lookup
    new_name = None
    if name == "search_targets" and res.total == 1:
        new_name = res.hits[0]["pl_name"]
    elif res.target and res.target != session.current_target:
        new_name = res.target
    if new_name and new_name != session.current_target:
        doc = lookup(new_name)
        if doc:
            session.set_target(doc)
    # Record evidence for successful searches
    if res.status in ("ok", "empty") and name not in ("save_proposal", "show_solar_system", "show_milky_way"):
        res.evidence_id = session.next_evidence_id()
        session.evidence.append(
            Evidence(
                evidence_id=res.evidence_id,
                tool=name,
                target=res.target,
                summary=res.summary or res.searched,
                total=res.total,
                searched=res.searched,
                sources=res.sources,
                records=compact_records(res.hits),
            )
        )
    await asyncio.to_thread(write_trace, session, name, args, res.total, res.took_ms, res.status, res.mode)
    return res


def deep(obj):
    return copy.deepcopy(obj)
