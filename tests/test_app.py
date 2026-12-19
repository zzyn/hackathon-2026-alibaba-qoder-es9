"""HTTP layer: SSE chat, confirm/cancel, record → replay (skipped when ES is down)."""
import json

import pytest
from fastapi.testclient import TestClient

from backend import app as appmod
from backend.agent import loop
from backend.es.client import es
from backend.replay import player
from tests.fake_llm import FakeClient

pytestmark = pytest.mark.skipif(not es().ping(), reason="ES not running")
client = TestClient(appmod.app)


def sse_events(resp):
    out, event = [], None
    for line in resp.text.splitlines():
        if line.startswith("event:"):
            event = line[6:].strip()
        elif line.startswith("data:"):
            out.append((event, json.loads(line[5:].strip())))
    return out


def chat(sid, msg, script, monkeypatch, record=None):
    monkeypatch.setattr(loop, "chat_client", lambda: FakeClient(script))
    url = "/api/chat" + (f"?record={record}" if record else "")
    return sse_events(client.post(url, json={"session_id": sid, "message": msg}))


def test_health():
    h = client.get("/api/health").json()
    assert h["es"]["ok"] and h["mode"] in ("live", "replay")


def test_record_then_replay(monkeypatch):
    appmod.STATE["mode"] = "live"
    sid = "pytest-app"
    client.post(f"/api/session/{sid}/reset")
    ev = chat(sid, "TRAPPIST-1 e 附近有异常事件吗？", [
        ("tools", [("search_alerts", {"target": "TRAPPIST-1 e"})]), ("text", "有 178 条")], monkeypatch, "pytest")
    assert [e for e, _ in ev][0] == "session" and ("done", ev[-1][1]) == ev[-1]
    eid = next(d["evidence_id"] for e, d in ev if e == "tool_result")
    ev = chat(sid, "整理提案", [
        ("tools", [("save_proposal", {"rationale": f"r [{eid}]", "priority": "low", "evidence_refs": [eid]})]),
        ("text", "请确认")], monkeypatch, "pytest")
    draft = next(d["draft"] for e, d in ev if e == "ui_action" and d["type"] == "show_draft")
    # cancel path writes nothing
    assert client.delete(f"/api/proposals/{draft['draft_id']}", params={"session_id": sid}).json() == {
        "cancelled": True, "written": False}
    assert client.post(f"/api/proposals/{draft['draft_id']}/confirm", json={"session_id": sid}).status_code == 404
    ev = chat(sid, "再整理一次", [
        ("tools", [("save_proposal", {"rationale": f"r [{eid}]", "priority": "low", "evidence_refs": [eid]})]),
        ("text", "请确认")], monkeypatch, "pytest")
    draft = next(d["draft"] for e, d in ev if e == "ui_action" and d["type"] == "show_draft")
    out = client.post(f"/api/proposals/{draft['draft_id']}/confirm", json={"session_id": sid}).json()
    assert out["readback"]["proposal_id"] == out["proposal_id"]
    assert client.get(f"/api/proposals/{out['proposal_id']}").json()["target"] == "TRAPPIST-1 e"
    assert player.turn_messages("pytest") == ["TRAPPIST-1 e 附近有异常事件吗？", "整理提案", "再整理一次"]

    # Replay: model and ES must not be touched
    monkeypatch.setattr(loop, "chat_client", lambda: (_ for _ in ()).throw(AssertionError("model called")))
    client.post("/api/mode", json={"mode": "replay", "scene": "pytest"})
    try:
        monkeypatch.setattr(player, "_mark", player._mark)
        rsid = "pytest-replay"
        ev = sse_events(client.post("/api/chat", json={"session_id": rsid, "message": "x"}))
        tr = next(d for e, d in ev if e == "tool_result")
        assert tr["mode"] == "replay" and tr["total"] > 0
        for _ in range(2):
            ev = sse_events(client.post("/api/chat", json={"session_id": rsid, "message": "x"}))
        d = next(d["draft"] for e, d in ev if e == "ui_action" and d["type"] == "show_draft")
        rc = client.post(f"/api/proposals/{d['draft_id']}/confirm", json={"session_id": rsid}).json()
        assert rc["mode"] == "replay" and rc["proposal_id"] == out["proposal_id"]
    finally:
        client.post("/api/mode", json={"mode": "live", "scene": "demo"})
        (player.DIR / "pytest.jsonl").unlink(missing_ok=True)
