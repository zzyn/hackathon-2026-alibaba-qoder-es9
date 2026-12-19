"""FastAPI app: chat SSE, session, proposals, health, mode (设计 7)."""
import json
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse

from backend.agent.loop import focus_action, run_turn
from backend.agent.state import get_session, reset_session
from backend.config import ROOT, settings
from backend.es.client import es
from backend.replay import player
from backend.tools import proposal
from backend.tools.resolve import resolve
from backend.tools.base import ToolError

app = FastAPI(title="StarWarp")
STATE = {"mode": settings.mode, "scene": "demo"}


@app.on_event("startup")
def _warm():
    """Preload planet-name patterns so the first turn isn't slowed down (需求 N1)."""
    if STATE["mode"] == "live":
        try:
            from backend.llm import embed
            from backend.tools.resolve import _name_patterns
            _name_patterns()
            embed(["warmup"])  # load the local embedding model once
            from backend.tools.solar import snapshot
            snapshot()  # astropy import + ephemeris: ~5 s cold
        except Exception as e:
            print(f"[startup] name patterns not loaded: {e}")


class ChatIn(BaseModel):
    session_id: str | None = None
    message: str


class TargetIn(BaseModel):
    name: str


class ConfirmIn(BaseModel):
    session_id: str


class ModeIn(BaseModel):
    mode: str
    scene: str | None = None


def sse(gen):
    async def wrap():
        async for item in gen:
            yield {"event": item["event"], "data": json.dumps(item["data"], ensure_ascii=False, default=str)}
    return EventSourceResponse(wrap())


@app.post("/api/chat")
async def chat(body: ChatIn, record: str | None = None):
    session = get_session(body.session_id)

    async def gen():
        yield {"event": "session", "data": {"session_id": session.session_id, "mode": STATE["mode"]}}
        if STATE["mode"] == "replay":
            session.replay_turn += 1
            async for item in player.play_turn(STATE["scene"], session.replay_turn):
                if item["event"] == "ui_action" and item["data"].get("type") == "show_draft":
                    session.drafts[item["data"]["draft"]["draft_id"]] = item["data"]["draft"]
                yield item
            return
        rec = player.Recorder(record, session.turn + 1, body.message, fresh=session.turn == 0) if record else None
        try:
            async for item in run_turn(session, body.message):
                if rec:
                    rec.write(item)
                yield item
        except Exception as e:
            item = {"event": "error", "data": {"reason": f"{type(e).__name__}: {e}"}}
            yield item
            yield {"event": "done", "data": {}}
        if rec:
            session.record_scene = record

    return sse(gen())


@app.post("/api/session/{sid}/target")
def set_target(sid: str, body: TargetIn):
    session = get_session(sid)
    if STATE["mode"] == "replay":
        return {"current_target": body.name, "mode": "replay"}
    try:
        doc = resolve(session, body.name)
    except ToolError as e:
        raise HTTPException(404, str(e))
    changed = session.set_target(doc)
    return {"current_target": session.current_target, "changed": changed, "focus": focus_action(doc)}


AUDIT_ESQL = """FROM logs-starwarp.trace-default
| WHERE session_id == ?
| KEEP @timestamp, turn, tool, total, took_ms, status, mode
| SORT @timestamp
| LIMIT 200"""


@app.get("/api/session/{sid}/audit")
def audit(sid: str):
    """The session's full call timeline, read back from the LogsDB trace data stream with ES|QL."""
    try:
        es().indices.refresh(index="logs-starwarp.trace-default")
        r = es().esql.query(query=AUDIT_ESQL, params=[sid])
    except Exception as e:
        raise HTTPException(503, f"审计查询失败：{type(e).__name__}")
    cols = [c["name"] for c in r["columns"]]
    return {"esql": AUDIT_ESQL, "params": [sid], "took_ms": r.get("took"), "rows": [dict(zip(cols, v)) for v in r["values"]]}


@app.post("/api/session/{sid}/reset")
def reset(sid: str):
    reset_session(sid)
    return {"ok": True}


@app.post("/api/proposals/{draft_id}/confirm")
def confirm(draft_id: str, body: ConfirmIn):
    session = get_session(body.session_id)
    if STATE["mode"] == "replay":
        n = session.replay_confirms
        session.replay_confirms += 1
        data = player.confirm_response(STATE["scene"], n)
        if not data:
            raise HTTPException(404, "回放场景中没有录制确认写入")
        return {**data, "mode": "replay"}
    try:
        data = proposal.confirm(session, draft_id)
    except KeyError:
        raise HTTPException(404, "草稿不存在，或已被更新的版本取代")
    except proposal.DraftError as e:
        raise HTTPException(409, str(e))
    data["mode"] = "live"
    if session.record_scene:
        player.Recorder(session.record_scene, session.turn, "").write({"event": "confirm_response", "data": data})
    return data


@app.delete("/api/proposals/{draft_id}")
def cancel(draft_id: str, session_id: str):
    session = get_session(session_id)
    draft = session.drafts.get(draft_id)
    if draft and draft.get("proposal_id"):  # already saved: cancelling cannot un-write it
        return {"cancelled": False, "written": True, "proposal_id": draft["proposal_id"]}
    existed = session.drafts.pop(draft_id, None) is not None
    return {"cancelled": existed, "written": False}


@app.get("/api/proposals/{pid}")
def get_proposal(pid: str):
    if STATE["mode"] == "replay":
        doc = next((l["data"]["readback"] for l in player.load(STATE["scene"])
                    if l["event"] == "confirm_response" and l["data"]["proposal_id"] == pid), None)
        if not doc:
            raise HTTPException(404, "未找到（回放）")
        return {**doc, "mode": "replay"}
    doc = proposal.get(pid)
    if not doc:
        raise HTTPException(404, "未找到")
    return doc


SKY_CACHE = ROOT / "data" / "cache" / "sky"
HIPS2FITS = "https://alasky.cds.unistra.fr/hips-image-services/hips2fits"


@app.get("/api/skyimage")
def skyimage(ra: float, dec: float, fov: float = 0.3, w: int = 640, h: int = 360):
    """DSS2 colour cutout (TAN, north up, east left) via CDS hips2fits, cached on disk.
    In replay mode only the cache is used, so the sky image works offline."""
    import httpx
    from fastapi.responses import Response

    if not (0 <= ra <= 360 and -90 <= dec <= 90 and 0.01 <= fov <= 3 and 64 <= w <= 1600 and 64 <= h <= 1600):
        raise HTTPException(400, "参数超出范围")
    SKY_CACHE.mkdir(parents=True, exist_ok=True)
    path = SKY_CACHE / f"dss2_{ra:.4f}_{dec:.4f}_{fov:.3f}_{w}x{h}.jpg"
    if not path.exists():
        if STATE["mode"] == "replay":
            raise HTTPException(404, "回放模式下没有该天区影像的缓存")
        r = httpx.get(HIPS2FITS, params={"hips": "CDS/P/DSS2/color", "width": w, "height": h, "fov": fov,
                                         "projection": "TAN", "coordsys": "icrs", "ra": ra, "dec": dec,
                                         "format": "jpg"}, timeout=30)
        if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image"):
            raise HTTPException(502, f"hips2fits 返回 {r.status_code}")
        path.write_bytes(r.content)
    return Response(path.read_bytes(), media_type="image/jpeg", headers={"Cache-Control": "max-age=86400"})


ALLSKY = {"mellinger": ("CDS/P/Mellinger/color", "Mellinger 全天彩色巡天")}


@app.get("/api/allsky")
def allsky(survey: str = "mellinger", w: int = 4096):
    """Whole-sky image in plate carrée (CAR), centred on RA 180°, RA increasing to the left; cached on disk.
    u = (360° − RA) / 360°, v = (90° − Dec) / 180°. Replay mode reads only the cache (works offline)."""
    import httpx
    from fastapi.responses import Response

    if survey not in ALLSKY or w not in (2048, 4096):
        raise HTTPException(400, "survey 只能是 mellinger，w 只能是 2048 或 4096")
    SKY_CACHE.mkdir(parents=True, exist_ok=True)
    path = SKY_CACHE / f"allsky_{survey}_{w}.jpg"
    if not path.exists():
        if STATE["mode"] == "replay":
            raise HTTPException(404, "回放模式下没有全天图缓存")
        r = httpx.get(HIPS2FITS, params={"hips": ALLSKY[survey][0], "width": w, "height": w // 2, "fov": 360,
                                         "projection": "CAR", "coordsys": "icrs", "ra": 180, "dec": 0,
                                         "format": "jpg"}, timeout=180)
        if r.status_code != 200 or not r.headers.get("content-type", "").startswith("image"):
            raise HTTPException(502, f"hips2fits 返回 {r.status_code}")
        path.write_bytes(r.content)
    return Response(path.read_bytes(), media_type="image/jpeg", headers={"Cache-Control": "max-age=86400"})


_STARMAP: list | None = None


@app.get("/api/starmap")
def starmap():
    """Every known exoplanet host (one point per system) with real RA/Dec/distance, for the 3D map background."""
    global _STARMAP
    cache = ROOT / "data" / "cache" / "starmap_v2.json"  # v2 adds st_teff
    if _STARMAP is None and cache.exists():
        _STARMAP = json.loads(cache.read_text())  # also lets replay mode work with ES down
    if _STARMAP is None:
        from elasticsearch.helpers import scan

        from backend.config import IDX_EXOPLANETS
        hosts: dict[str, list] = {}
        for h in scan(es(), index=IDX_EXOPLANETS, query={"query": {"exists": {"field": "dist_ly"}}},
                      _source=["hostname", "ra", "dec", "dist_ly", "st_teff"]):
            s = h["_source"]
            e = hosts.setdefault(s["hostname"], [s["hostname"], round(s["ra"], 4), round(s["dec"], 4),
                                                  round(s["dist_ly"], 2), 0, None])
            e[4] += 1
            if e[5] is None and s.get("st_teff"):
                e[5] = round(s["st_teff"])
        _STARMAP = sorted(hosts.values(), key=lambda x: x[3])
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps(_STARMAP))
    return {"fields": ["hostname", "ra", "dec", "dist_ly", "n_planets", "st_teff"], "hosts": _STARMAP}


@app.get("/api/solar")
def solar_now():
    """Solar-system snapshot for opening the tab directly (the same data the show_solar_system tool returns)."""
    from backend.tools.solar import snapshot
    return snapshot()


@app.get("/api/milkyway")
def milkyway_facts():
    """Same facts the show_milky_way tool returns, for opening the tab directly; cached so replay works offline."""
    from backend.tools.milkyway import facts
    cache = ROOT / "data" / "cache" / "milkyway.json"
    try:
        f = facts()
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps(f))
        return f
    except Exception:
        if cache.exists():
            return json.loads(cache.read_text())
        raise HTTPException(503, "ES 不可用，且没有银河系数据缓存")


@app.get("/api/health")
def health():
    out = {"mode": STATE["mode"], "scene": STATE["scene"], "scenes": player.scenes(),
           "model": settings.llm_model, "model_configured": bool(settings.llm_api_key)}
    try:
        info = es().info()
        out["es"] = {"ok": True, "version": info["version"]["number"]}
    except Exception as e:
        out["es"] = {"ok": False, "error": str(e)[:200]}
    return out


@app.post("/api/mode")
def set_mode(body: ModeIn):
    if body.mode not in ("live", "replay"):
        raise HTTPException(400, "mode 只能是 live 或 replay")
    STATE["mode"] = body.mode
    if body.scene:
        STATE["scene"] = body.scene
    return {**STATE, "turns": player.turn_messages(STATE["scene"]) if body.mode == "replay" else []}


@app.get("/api/replay/{scene}")
def replay_info(scene: str):
    return {"scene": scene, "turns": player.turn_messages(scene)}


DIST = ROOT / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/")
    def index():
        return FileResponse(DIST / "index.html")
