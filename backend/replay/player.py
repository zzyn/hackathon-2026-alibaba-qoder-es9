"""Record live SSE events and replay them without model/ES (设计 9; 需求 9)."""
import asyncio
import json
import time
from pathlib import Path
from typing import AsyncIterator

DIR = Path(__file__).parent / "recordings"
DIR.mkdir(exist_ok=True)


def _safe(scene: str) -> str:
    return "".join(ch for ch in scene if ch.isalnum() or ch in "-_") or "demo"


class Recorder:
    def __init__(self, scene: str, turn: int, message: str, fresh: bool = False):
        self.path = DIR / f"{_safe(scene)}.jsonl"
        self.turn, self.message = turn, message
        self.t = time.perf_counter()
        if fresh and self.path.exists():
            self.path.unlink()  # a new recording starts with turn 1

    def write(self, item: dict) -> None:
        now = time.perf_counter()
        line = {"turn": self.turn, "message": self.message, "dt": round(now - self.t, 3), **item}
        self.t = now
        with self.path.open("a") as f:
            f.write(json.dumps(line, ensure_ascii=False, default=str) + "\n")


def scenes() -> list[str]:
    return sorted(p.stem for p in DIR.glob("*.jsonl"))


def load(scene: str) -> list[dict]:
    p = DIR / f"{_safe(scene)}.jsonl"
    return [json.loads(l) for l in p.read_text().splitlines() if l.strip()] if p.exists() else []


def turn_messages(scene: str) -> list[str]:
    seen: dict[int, str] = {}
    for l in load(scene):
        if l.get("event") not in ("confirm_response",):
            seen.setdefault(l["turn"], l["message"])
    return [seen[k] for k in sorted(seen)]


def _mark(data):
    if isinstance(data, dict) and "mode" in data:
        data = {**data, "mode": "replay"}
    return data


async def play_turn(scene: str, turn: int, speed: float = 1.0) -> AsyncIterator[dict]:
    lines = [l for l in load(scene) if l["turn"] == turn and l["event"] != "confirm_response"]
    if not lines:
        yield {"event": "error", "data": {"reason": f"回放场景“{scene}”没有第 {turn} 轮录制"}}
        yield {"event": "done", "data": {"turn": turn}}
        return
    for l in lines:
        await asyncio.sleep(min(l["dt"], 3.0) / speed)
        yield {"event": l["event"], "data": _mark(l["data"])}


def confirm_response(scene: str, nth: int) -> dict | None:
    items = [l for l in load(scene) if l["event"] == "confirm_response"]
    return items[nth]["data"] if nth < len(items) else None
