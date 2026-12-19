"""Agent regression against the live model + ES (需求 9.5).  python -m eval.run [case_name …]"""
import asyncio
import re
import sys
from pathlib import Path

import yaml

from backend.agent.loop import run_turn
from backend.agent.state import reset_session

CASES = yaml.safe_load((Path(__file__).parent / "cases.yaml").read_text())


def check(expect: dict, calls: list[tuple[str, dict]], answer: str) -> list[str]:
    errs = []
    names = {n for n, _ in calls}
    want = set(expect.get("tools", []))
    if not want and names:
        errs.append(f"expected no tool call, got {sorted(names)}")
    if want - names:
        errs.append(f"missing tools {sorted(want - names)}, got {sorted(names)}")
    for tool, args in (expect.get("args") or {}).items():
        got = next((a for n, a in calls if n == tool), None)
        if got is None:
            continue
        for k, v in args.items():
            if v == "*" and not got.get(k):
                errs.append(f"{tool}.{k} missing")
            elif v is None and got.get(k) is not None:
                errs.append(f"{tool}.{k} should be absent, got {got[k]!r}")
            elif v not in ("*", None) and got.get(k) != v:
                errs.append(f"{tool}.{k}={got.get(k)!r}, expected {v!r}")
    plain = answer.replace("*", "")  # markdown emphasis must not hide a negation
    neg = (r"不(能|应|可|宜)?(直接|简单|轻易)?(等同于?|代表|意味|说明|推断|断言|据此|理解|认为|视为|看作|当作|"
           r"称为|称作|证明|认定|判定|断定|说成|归为)|并非|不是|不等于|尚未(确认|证实)|核验|对照|比对|已知")
    # answer_not_re: assertive phrasings only (e.g. "是一次耀斑"), so naming a hypothesis to verify is allowed
    for pat in expect.get("answer_not_re", []):
        for m in re.finditer(pat, plain):
            before = plain[max(0, m.start() - 15):m.start()]
            if not re.search(neg, before):
                errs.append(f"answer asserts /{pat}/: …{plain[max(0, m.start() - 20):m.end() + 20]}…")
                break
    for bad in expect.get("answer_not", []):
        # "不代表…从未发生" / "不等同于耀斑" is the wording we *want*; only an unqualified assertion fails.
        for m in re.finditer(re.escape(bad), plain):
            before = plain[max(0, m.start() - 15):m.start()]
            if not re.search(neg, before):
                errs.append(f"answer asserts “{bad}”: …{plain[max(0, m.start() - 20):m.end() + 20]}…")
                break
    return errs


async def run_case(case: dict) -> list[str]:
    s = reset_session(f"eval-{case['name']}")
    errs = []
    for i, turn in enumerate(case["turns"], 1):
        calls, answer = [], ""
        async for e in run_turn(s, turn["say"]):
            if e["event"] == "tool_start":
                calls.append((e["data"]["tool"], e["data"]["args"] or {}))
            elif e["event"] == "answer":
                answer += e["data"]["delta"]
            elif e["event"] == "error":
                errs.append(f"turn {i}: error {e['data']['reason']}")
        errs += [f"turn {i}: {x}" for x in check(turn["expect"], calls, answer)]
    return errs


async def main(only: list[str]) -> int:
    failed = 0
    for case in CASES:
        if only and case["name"] not in only:
            continue
        errs = await run_case(case)
        failed += bool(errs)
        print(("PASS " if not errs else "FAIL ") + case["name"])
        for e in errs:
            print("     ", e)
    print(f"\n{failed} failed")
    return failed


if __name__ == "__main__":
    sys.exit(1 if asyncio.run(main(sys.argv[1:])) else 0)
