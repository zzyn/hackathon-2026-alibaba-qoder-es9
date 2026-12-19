"""save_proposal: draft → user confirm → write → read-back (设计 4.5; 需求 5)."""
import re
import secrets
import time
from datetime import datetime, timezone

from backend.agent.state import Session
from backend.config import DS_PROPOSALS
from backend.es.client import es
from backend.tools.base import ToolError, ToolResult, iso_now, write_trace

DISCLAIMER = "本提案仅为观测候选说明，保存提案不代表已安排望远镜观测。"

SCHEMA = {
    "type": "function",
    "function": {
        "name": "save_proposal",
        "description": (
            "为当前目标生成观测提案草稿。草稿会展示给用户，由用户点击确认后才写入；本工具本身不会写入。"
            "evidence_refs 只能填当前会话“可引用的证据”中属于当前目标（或不绑定目标）的 evidence_id。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "rationale": {"type": "string", "description": "观测理由，一行一条；每一行都必须用 [ev_xxxx] 标注它所依据的证据"},
                "priority": {"type": "string", "enum": ["high", "medium", "low"]},
                "evidence_refs": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["rationale", "priority", "evidence_refs"],
        },
    },
}


DRAFT_TTL_S = 30 * 60
CITE = re.compile(r"\[(ev_\d{4})\]")


def save_proposal(session: Session, args: dict) -> ToolResult:
    if not session.current_target_doc:
        raise ToolError("没有当前目标，无法生成提案。请先向用户确认目标。")
    rationale = (args.get("rationale") or "").strip()
    if not rationale:
        raise ToolError("rationale 不能为空")
    if args.get("priority") not in ("high", "medium", "low"):
        raise ToolError("priority 只能是 high/medium/low")
    refs = list(dict.fromkeys(args.get("evidence_refs") or []))
    if not refs:
        raise ToolError("evidence_refs 不能为空：提案必须引用证据")
    target = session.current_target
    lines = [ln.strip() for ln in rationale.splitlines() if ln.strip()]
    uncited = [ln for ln in lines if not CITE.search(ln)]
    if uncited:
        raise ToolError(f"每条观测理由都要在同一行用 [ev_xxxx] 标注证据，以下行没有：{uncited[:2]}。请重新生成。")
    cited = set(CITE.findall(rationale))
    if cited - set(refs):
        raise ToolError(f"理由里引用了 {sorted(cited - set(refs))}，但它们不在 evidence_refs 中。请重新生成。")
    snaps = []
    for eid in refs:
        ev = session.find_evidence(eid)
        if ev is None:
            raise ToolError(f"证据 {eid} 不存在于当前会话，草稿被拒绝。请只引用“可引用的证据”中的编号后重新生成。")
        if ev.target not in (None, target):
            raise ToolError(f"证据 {eid} 属于 {ev.target}，不属于当前目标 {target}。")
        records = ev.records
        if ev.tool == "search_targets":
            records = [r for r in ev.records if r.get("pl_name") == target]
            if not records:
                raise ToolError(f"星表证据 {eid} 的结果里不包含当前目标 {target}，不能作为它的依据。")
        snaps.append({"evidence_id": ev.evidence_id, "tool": ev.tool, "searched": ev.searched,
                      "total": ev.total, "sources": ev.sources, "summary": ev.summary, "records": records})
    doc = session.current_target_doc
    prev = next(iter(session.drafts.values()), None)
    version = prev["version"] + 1 if prev and prev["target"] == target else 1
    draft_id = "draft_" + secrets.token_hex(4)
    draft = {
        "draft_id": draft_id,
        "version": version,
        "target": doc["pl_name"],
        "ra": doc["ra"],  # coordinates come from ES, never from the model
        "dec": doc["dec"],
        "rationale": rationale,
        "priority": args["priority"],
        "evidence": snaps,
        "disclaimer": DISCLAIMER,
        "expires_at": time.time() + DRAFT_TTL_S,
        "proposal_id": None,
    }
    session.drafts.clear()  # only the latest draft can be confirmed
    session.drafts[draft_id] = draft
    res = ToolResult(
        tool="save_proposal",
        status="pending_confirmation",
        total=0,
        searched="（草稿，尚未写入）",
        target=doc["pl_name"],
        extra={"draft": draft,
               "note": "草稿已展示给用户，等待用户点击“确认保存”。在你的回答里提醒用户确认，不要声称已保存。"},
    )
    res.ui_actions.append({"type": "show_draft", "draft": draft})
    return res


class DraftError(Exception):
    """The draft cannot be confirmed (superseded, expired, target changed)."""


def confirm(session: Session, draft_id: str, mode: str = "live") -> dict:
    draft = session.drafts.get(draft_id)
    if draft is None:
        raise KeyError(draft_id)
    if draft["proposal_id"] is None:  # not written yet: check it is still valid
        if time.time() > draft["expires_at"]:
            raise DraftError("草稿已超过 30 分钟，已失效，请重新生成。")
        if draft["target"] != session.current_target:
            raise DraftError(f"当前目标已变为 {session.current_target}，这份 {draft['target']} 的草稿已失效。")
    t0 = time.perf_counter()
    write_ms = 0
    if draft["proposal_id"] is None:
        pid = f"SW-{datetime.now(timezone.utc):%Y%m%d}-{secrets.token_hex(2)}"
        document = {
            "@timestamp": iso_now(),
            "event": {"dataset": "starwarp.proposals"},
            "proposal_id": pid,
            "version": draft["version"],
            "status": "saved",
            "author": "agent",
            "session_id": session.session_id,
            "target": draft["target"],
            "ra": draft["ra"],
            "dec": draft["dec"],
            "rationale": draft["rationale"],
            "priority": draft["priority"],
            "evidence": draft["evidence"],  # object, enabled=false: stored verbatim, item by item
            "disclaimer": draft["disclaimer"],
        }
        es().index(index=DS_PROPOSALS, op_type="create", document=document, refresh="wait_for")
        draft["proposal_id"] = pid  # a second confirm of this draft returns it without writing again
        write_ms = int((time.perf_counter() - t0) * 1000)
        write_trace(session, "proposal_write", {"proposal_id": pid}, 1, write_ms, "ok", mode)
    pid = draft["proposal_id"]

    t0 = time.perf_counter()
    q = {"term": {"proposal_id": pid}}
    found = get(pid)
    if found is None:
        time.sleep(1)
        found = get(pid)
    read_ms = int((time.perf_counter() - t0) * 1000)
    write_trace(session, "proposal_readback", {"proposal_id": pid}, 1 if found else 0, read_ms,
                "ok" if found else "empty", mode)
    return {
        "proposal_id": pid,
        "version": draft["version"],
        "already_saved": write_ms == 0,
        "readback": found,
        "readback_query": {"index": DS_PROPOSALS, "query": q},
        "write_ms": write_ms,
        "read_ms": read_ms,
        "status": "ok" if found else "written_but_not_found",
    }


def get(pid: str) -> dict | None:
    r = es().search(index=DS_PROPOSALS, query={"term": {"proposal_id": pid}}, size=1)
    hits = r["hits"]["hits"]
    return hits[0]["_source"] if hits else None
