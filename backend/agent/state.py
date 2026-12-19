"""In-memory session state (设计 6)."""
import itertools
import uuid
from dataclasses import dataclass, field

FILTER_KEYS = ("dist_ly_max", "rade_min", "rade_max", "eqt_min", "eqt_max", "sort_by",
               "names", "hostname", "method", "year_min", "year_max")


@dataclass
class Evidence:
    evidence_id: str
    tool: str
    target: str | None  # None = not bound to a target (search_targets)
    summary: str
    total: int
    searched: str
    sources: list[str]
    records: list[dict] = field(default_factory=list)  # compact hit records, snapshotted into proposals


@dataclass
class Session:
    session_id: str
    turn: int = 0
    current_target: str | None = None  # pl_name
    current_target_doc: dict | None = None
    active_filters: dict = field(default_factory=dict)
    candidates: list[str] = field(default_factory=list)  # pl_name, in result order
    evidence: list[Evidence] = field(default_factory=list)
    drafts: dict = field(default_factory=dict)
    history: list[dict] = field(default_factory=list)  # [{role, content}] user/assistant text only
    _ev_counter: itertools.count = field(default_factory=lambda: itertools.count(1))
    replay_turn: int = 0
    replay_confirms: int = 0
    record_scene: str | None = None

    def next_evidence_id(self) -> str:
        return f"ev_{next(self._ev_counter):04d}"

    def merge_filters(self, new: dict, refine: bool) -> tuple[dict, dict]:
        """Return (merged_filters, filter_diff). refine=True keeps unspecified fields (需求 2.1, 2.2)."""
        given = {k: v for k, v in new.items() if k in FILTER_KEYS and v is not None}
        merged = {**self.active_filters, **given} if refine else given
        merged.setdefault("sort_by", "distance")
        prev = self.active_filters
        diff = {}
        if prev:
            for k in sorted(set(prev) | set(merged)):
                if prev.get(k) != merged.get(k):
                    diff[k] = [prev.get(k), merged.get(k)]
        return merged, diff

    def set_target(self, doc: dict) -> bool:
        """Set current target. Returns True if it changed (and target-bound evidence was cleared)."""
        name = doc["pl_name"]
        if name == self.current_target:
            self.current_target_doc = doc
            return False
        self.current_target = name
        self.current_target_doc = doc
        self.evidence = [e for e in self.evidence if e.target is None]  # 需求 2.5
        self.drafts.clear()
        return True

    def find_evidence(self, eid: str) -> Evidence | None:
        return next((e for e in self.evidence if e.evidence_id == eid), None)

    def summary_for_model(self) -> str:
        d = self.current_target_doc or {}
        params = ""
        if d:
            fmt = lambda v, n: "未知" if v is None else f"{v:.{n}f}"
            params = (f"（NASA pscomppars：宿主星 {d.get('hostname')}，距离 {fmt(d.get('dist_ly'), 1)} 光年，"
                      f"半径 {fmt(d.get('pl_rade'), 2)} R⊕，平衡温度 {fmt(d.get('pl_eqt'), 0)} K，"
                      f"入射流量 {fmt(d.get('pl_insol'), 2)} 倍地球，RA {d.get('ra'):.4f}°，Dec {d.get('dec'):.4f}°）")
        lines = [
            f"当前目标: {self.current_target or '（未设定）'}{params}",
            f"当前筛选条件 active_filters: {self.active_filters or '（无）'}",
            f"上一轮候选（按顺序）: {', '.join(self.candidates[:25]) or '（无）'}",
            "可引用的证据:",
        ]
        if not self.evidence:
            lines.append("  （无）")
        for e in self.evidence:
            lines.append(f"  {e.evidence_id} [{e.tool}] 目标={e.target or '-'} 命中={e.total}：{e.summary}")
        return "\n".join(lines)


_sessions: dict[str, Session] = {}


def get_session(session_id: str | None) -> Session:
    sid = session_id or uuid.uuid4().hex[:12]
    if sid not in _sessions:
        _sessions[sid] = Session(session_id=sid)
    return _sessions[sid]


def reset_session(session_id: str) -> Session:
    _sessions.pop(session_id, None)
    return get_session(session_id)
