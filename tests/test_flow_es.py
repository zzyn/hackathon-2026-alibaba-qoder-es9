"""End-to-end loop on real ES with a scripted model (skipped when ES is down)."""
import asyncio
import json
import re

import pytest

from backend.agent import loop
from backend.agent.state import get_session
from backend.es.client import es
from backend.tools import proposal
from tests.fake_llm import FakeClient

pytestmark = pytest.mark.skipif(not es().ping(), reason="ES not running")


def run(session, msg, script, monkeypatch):
    fake = FakeClient(script)
    monkeypatch.setattr(loop, "chat_client", lambda: fake)

    async def go():
        return [e async for e in loop.run_turn(session, msg)]

    return asyncio.run(go()), fake


def results(events, tool=None):
    return [e["data"] for e in events if e["event"] == "tool_result" and (tool is None or e["data"]["tool"] == tool)]


def last_tool_content(fake):
    return [json.loads(m["content"]) for m in fake.seen[-1] if m["role"] == "tool"]


def test_demo_script(monkeypatch):
    s = get_session("pytest-demo")
    # Round 1
    ev, _ = run(s, "帮我找距离地球 120 光年以内、大小接近地球的行星", [
        ("tools", [("search_targets", {"refine": False, "dist_ly_max": 120, "rade_min": 0.8, "rade_max": 1.5})]),
        ("text", "共找到…"),
    ], monkeypatch)
    r1 = results(ev, "search_targets")[0]
    assert r1["status"] == "ok" and r1["total"] > 50 and r1["excluded_missing"] > 0
    # Round 2: only distance changes
    ev, _ = run(s, "范围缩小到 50 光年以内，按平衡温度接近地球排序", [
        ("tools", [("search_targets", {"refine": True, "dist_ly_max": 50, "sort_by": "eqt_near_earth"})]),
        ("text", "收窄后…"),
    ], monkeypatch)
    r2 = results(ev, "search_targets")[0]
    assert r2["filter_diff"] == {"dist_ly_max": [120, 50], "sort_by": ["distance", "eqt_near_earth"]}
    assert r2["active_filters"]["rade_min"] == 0.8
    assert "TRAPPIST-1 e" in s.candidates
    # Round 3: mention sets current target; parallel literature (skipped w/o key) + alerts
    ev, fake = run(s, "TRAPPIST-1 e 附近有异常事件吗？", [
        ("tools", [("search_alerts", {})]),
        ("text", "周边…"),
    ], monkeypatch)
    assert s.current_target == "TRAPPIST-1 e"
    ra = results(ev, "search_alerts")[0]
    assert ra["status"] == "ok" and ra["total"] > 0 and ra["radius_arcmin"] == 3
    assert "TRAPPIST-1 e" in fake.seen[0][-2]["content"]  # state summary carries current target
    alert_ev = ra["evidence_id"]
    # Round 4: bad evidence ref is rejected, model retries, draft pending, nothing written yet
    ev, fake = run(s, "整理一份观测提案并保存", [
        ("tools", [("save_proposal", {"rationale": "x [ev_9999]", "priority": "high", "evidence_refs": ["ev_9999"]})]),
        ("tools", [("save_proposal", {"rationale": f"周边有告警 [{alert_ev}]", "priority": "medium",
                                      "evidence_refs": [r2["evidence_id"], alert_ev]})]),
        ("text", "草稿已生成，请确认"),
    ], monkeypatch)
    rs = results(ev, "save_proposal")
    assert rs[0]["status"] == "error" and "ev_9999" in rs[0]["error"]
    assert rs[1]["status"] == "pending_confirmation"
    draft = [e["data"]["draft"] for e in ev if e["event"] == "ui_action" and e["data"]["type"] == "show_draft"][0]
    assert draft["ra"] == pytest.approx(346.6263919)
    out = proposal.confirm(s, draft["draft_id"])
    assert re.match(r"SW-\d{8}-[0-9a-f]{4}$", out["proposal_id"])
    assert out["readback"]["proposal_id"] == out["proposal_id"] and out["status"] == "ok"
    # Encore: target switch clears evidence; empty result keeps searched scope
    ev, _ = run(s, "TOI-700 d 附近有异常事件吗？", [
        ("tools", [("search_alerts", {"target": "TOI-700 d"})]),
        ("text", "…"),
    ], monkeypatch)
    re_ = results(ev, "search_alerts")[0]
    assert re_["status"] == "empty" and "3 角分" in re_["searched"] and "ZTF" in re_["searched"]
    assert s.current_target == "TOI-700 d"
    assert alert_ev not in [e.evidence_id for e in s.evidence]
    assert re_["evidence_id"] in [e.evidence_id for e in s.evidence]


def test_no_target_asks_back(monkeypatch):
    s = get_session("pytest-noref")
    ev, fake = run(s, "它附近有异常吗？", [
        ("tools", [("search_alerts", {})]),
        ("text", "请问您指的是哪一颗？"),
    ], monkeypatch)
    r = results(ev, "search_alerts")[0]
    assert r["status"] == "error" and "确认" in r["error"]


def test_step_limit(monkeypatch):
    s = get_session("pytest-steps")
    script = [("tools", [("search_alerts", {"target": "TRAPPIST-1 e"})])] * 6 + [("text", "已达上限")]
    ev, fake = run(s, "loop", script, monkeypatch)
    assert len(results(ev)) == 6
    assert "上限" in fake.seen[-1][-1]["content"]


def test_missing_radius_counted():
    """HD 40307 b (42 ly) has no pl_rade: excluded from a radius filter, but counted (需求 1.3)."""
    from backend.agent.state import Session
    from backend.tools.targets import search_targets
    with_r = search_targets(Session("m1"), {"refine": False, "dist_ly_max": 45, "rade_min": 0.8, "rade_max": 1.5, "size": 25})
    no_r = search_targets(Session("m2"), {"refine": False, "dist_ly_max": 45, "size": 25})
    assert "HD 40307 b" not in [h["pl_name"] for h in with_r.hits]
    assert with_r.extra["excluded_missing_by_field"]["半径"] >= 3  # HD 40307 b, c, d
    # distance-only filter: the excluded ones are exactly the planets with no distance at all
    from backend.es.client import es
    no_dist = es().count(index="exoplanets", query={"bool": {"must_not": {"exists": {"field": "dist_ly"}}}})["count"]
    assert no_r.extra["excluded_missing"] == no_dist


def _session_with_evidence():
    from backend.agent.state import Session
    from backend.tools.alerts import search_alerts
    from backend.tools.base import compact_records
    from backend.agent.state import Evidence
    from backend.tools.resolve import lookup
    from backend.tools.targets import search_targets
    s = Session("pytest-proposal")
    s.set_target(lookup("TRAPPIST-1 e"))
    a = search_alerts(s, {"target": "TRAPPIST-1 e"})
    t_with = search_targets(s, {"refine": False, "names": ["TRAPPIST-1 e"]})
    t_without = search_targets(s, {"refine": False, "names": ["TOI-700 d"]})
    for eid, r in (("ev_0001", a), ("ev_0002", t_with), ("ev_0003", t_without)):
        s.evidence.append(Evidence(eid, r.tool, r.target if r.tool != "search_targets" else None, r.summary,
                                   r.total, r.searched, r.sources, compact_records(r.hits)))
    s.set_target(lookup("TRAPPIST-1 e"))  # search_targets with one hit may have moved the target
    return s


def test_proposal_rules():
    from backend.tools.base import ToolError
    from backend.tools.proposal import save_proposal
    s = _session_with_evidence()
    with pytest.raises(ToolError, match="同一行"):
        save_proposal(s, {"rationale": "视场有告警 [ev_0001]\n温度接近地球", "priority": "high", "evidence_refs": ["ev_0001"]})
    with pytest.raises(ToolError, match="不在 evidence_refs"):
        save_proposal(s, {"rationale": "视场有告警 [ev_0001]\n温度 [ev_0002]", "priority": "high", "evidence_refs": ["ev_0001"]})
    with pytest.raises(ToolError, match="不包含当前目标"):
        save_proposal(s, {"rationale": "对比 [ev_0003]", "priority": "low", "evidence_refs": ["ev_0003"]})
    r = save_proposal(s, {"rationale": "视场有告警 [ev_0001]\n温度接近地球 [ev_0002]", "priority": "high",
                          "evidence_refs": ["ev_0001", "ev_0002"]})
    d = r.extra["draft"]
    assert d["version"] == 1
    cat = next(e for e in d["evidence"] if e["evidence_id"] == "ev_0002")
    assert [x["pl_name"] for x in cat["records"]] == ["TRAPPIST-1 e"]  # only the target's row is snapshotted
    alerts = next(e for e in d["evidence"] if e["evidence_id"] == "ev_0001")
    assert alerts["records"] and "object_id" in alerts["records"][0]


def test_draft_versions_expiry_and_idempotent_confirm():
    from backend.tools import proposal
    from backend.tools.resolve import lookup
    s = _session_with_evidence()
    args = {"rationale": "视场有告警 [ev_0001]", "priority": "medium", "evidence_refs": ["ev_0001"]}
    d1 = proposal.save_proposal(s, args).extra["draft"]
    d2 = proposal.save_proposal(s, args).extra["draft"]
    assert d2["version"] == 2
    with pytest.raises(KeyError):  # superseded by version 2
        proposal.confirm(s, d1["draft_id"])
    out1 = proposal.confirm(s, d2["draft_id"])
    out2 = proposal.confirm(s, d2["draft_id"])  # double click
    assert out1["proposal_id"] == out2["proposal_id"] and out2["already_saved"] is True
    n = es().count(index="logs-starwarp.proposals-default", query={"term": {"proposal_id": out1["proposal_id"]}})["count"]
    assert n == 1
    d3 = proposal.save_proposal(s, args).extra["draft"]
    d3["expires_at"] = 0
    with pytest.raises(proposal.DraftError, match="30 分钟"):
        proposal.confirm(s, d3["draft_id"])
    d4 = proposal.save_proposal(s, args).extra["draft"]
    s.set_target(lookup("TOI-700 d"))  # switching target clears the drafts (需求 2.5)
    with pytest.raises(KeyError):
        proposal.confirm(s, d4["draft_id"])
    s.drafts[d4["draft_id"]] = d4  # even if a stale draft survived, confirm refuses it
    with pytest.raises(proposal.DraftError, match="已失效"):
        proposal.confirm(s, d4["draft_id"])
