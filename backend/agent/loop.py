"""Agent loop: Qwen tool calling with backend-enforced state (设计 5)."""
import json
from typing import AsyncIterator

from backend.agent.prompt import SYSTEM
from backend.agent.state import Session
from backend.astro import norm_name
from backend.config import settings
from backend.llm import chat_client
from backend.tools import SCHEMAS, TOOLS
from backend.tools.base import run_tool
from backend.tools.resolve import find_mentioned, lookup

HISTORY_TURNS = 6


def ev(event: str, data) -> dict:
    return {"event": event, "data": data}


def focus_action(doc: dict) -> dict:
    return {"type": "focus", "target": doc["pl_name"], "ra": doc["ra"], "dec": doc["dec"],
            "dist_ly": doc.get("dist_ly")}


def detect_target_mention(message: str) -> dict | None:
    """An explicitly written planet name (matched against the full catalogue) becomes the current target."""
    name = find_mentioned(message)
    return lookup(name) if name else None


async def run_turn(session: Session, message: str) -> AsyncIterator[dict]:
    session.turn += 1
    mode = "live"

    # Backend-side reference resolution: explicit mention of a known candidate sets the current target.
    doc = detect_target_mention(message)
    if doc:
        changed = session.set_target(doc)
        yield ev("ui_action", focus_action(doc))
        if changed:
            yield ev("state", {"current_target": session.current_target, "reason": "对话中提到"})

    history = session.history[-HISTORY_TURNS * 2:]
    state_text = session.summary_for_model()
    # Make the context organisation visible: exactly what the model gets besides the system prompt (需求 6)
    yield ev("context", {"turn": session.turn, "state": state_text, "history_turns": len(history) // 2,
                         "history_limit": HISTORY_TURNS, "tools": [t["function"]["name"] for t in SCHEMAS],
                         "system_prompt_chars": len(SYSTEM)})
    messages: list[dict] = [
        {"role": "system", "content": SYSTEM},
        *history,
        {"role": "system", "content": "【会话状态】\n" + state_text},
        {"role": "user", "content": message},
    ]

    answer = ""
    client = chat_client()
    for step in range(settings.max_steps + 1):
        final_round = step == settings.max_steps
        if final_round:
            messages.append({"role": "system",
                             "content": f"已达到单轮 {settings.max_steps} 步工具调用上限。请基于已有结果作答，并说明达到了上限。"})
        stream = None
        for attempt in range(2):
            try:
                stream = await client.chat.completions.create(
                    model=settings.llm_model, messages=messages, stream=True, temperature=0.2,
                    **({} if final_round else {"tools": SCHEMAS}),
                    **({"parallel_tool_calls": True} if "dashscope" in settings.llm_base_url and not final_round else {}),
                )
                break
            except Exception as e:
                if attempt == 1:
                    yield ev("error", {"reason": f"模型接口调用失败：{e}。可切换到回放模式。"})
                    yield ev("done", {})
                    return
        text = ""
        calls: dict[int, dict] = {}
        async for chunk in stream:
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta
            if delta.content:
                text += delta.content
                yield ev("answer", {"delta": delta.content})
            for tc in delta.tool_calls or []:
                c = calls.setdefault(tc.index, {"id": "", "name": "", "arguments": ""})
                if tc.id:
                    c["id"] = tc.id
                if tc.function and tc.function.name:
                    c["name"] += tc.function.name
                if tc.function and tc.function.arguments:
                    c["arguments"] += tc.function.arguments
        if not calls:
            answer += text
            break

        messages.append({
            "role": "assistant", "content": text or None,
            "tool_calls": [{"id": c["id"], "type": "function",
                            "function": {"name": c["name"], "arguments": c["arguments"] or "{}"}}
                           for c in calls.values()],
        })
        for c in calls.values():
            name = c["name"]
            try:
                args = json.loads(c["arguments"] or "{}")
            except json.JSONDecodeError:
                args = None
            yield ev("tool_start", {"tool": name, "args": args, "call_id": c["id"]})
            if name not in TOOLS or not isinstance(args, dict):
                err = {"status": "error", "error": f"未知工具或参数不是合法 JSON：{name} {c['arguments']!r}"}
                yield ev("tool_result", {"tool": name, "call_id": c["id"], **err, "mode": mode})
                messages.append({"role": "tool", "tool_call_id": c["id"], "content": json.dumps(err, ensure_ascii=False)})
                continue
            before = session.current_target
            res = await run_tool(TOOLS[name][1], session, name, args)
            res.mode = mode
            if session.current_target != before and session.current_target_doc:
                yield ev("ui_action", focus_action(session.current_target_doc))
                yield ev("state", {"current_target": session.current_target, "reason": "工具结果"})
            yield ev("tool_result", {**res.to_event(), "call_id": c["id"]})
            for a in res.ui_actions:
                yield ev("ui_action", a)
            messages.append({"role": "tool", "tool_call_id": c["id"],
                             "content": json.dumps(res.for_model(), ensure_ascii=False, default=str)})

    session.history += [{"role": "user", "content": message}, {"role": "assistant", "content": answer}]
    yield ev("done", {"turn": session.turn, "current_target": session.current_target})
