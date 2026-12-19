"""M2 acceptance: the demo script (4 rounds + encore) end-to-end over HTTP/SSE, including confirm & read-back.

    python -m eval.demo [--base http://127.0.0.1:8765] [--record demo] [--runs 3]
"""
import argparse
import json
import re
import time

import httpx

from eval.run import check

SCRIPT = [
    "帮我找距离地球 120 光年以内、大小接近地球的行星",
    "范围缩小到 50 光年以内，按平衡温度接近地球排序",
    "TRAPPIST-1 e 有哪些相关研究？它附近有异常事件吗？",
    "整理一份观测提案并保存",
    "TOI-700 d 附近有异常事件吗？",
    "分析 TRAPPIST-1 e 宿主星的光变，有没有异常的亮度变化？",
    "太阳系在银河系的什么位置？太阳是怎么绕银河系转的？",
]


def chat(base, sid, msg, record):
    url = f"{base}/api/chat" + (f"?record={record}" if record else "")
    events, event = [], None
    with httpx.stream("POST", url, json={"session_id": sid, "message": msg}, timeout=180) as r:
        for line in r.iter_lines():
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                events.append((event, json.loads(line[5:].strip())))
    return events


def one_run(base, record=None) -> list[str]:
    sid = f"demo-{int(time.time())}"
    errs: list[str] = []
    results: dict = {}

    def turn(i, msg):
        t0 = time.time()
        ev = chat(base, sid, msg, record)
        tools = [d for e, d in ev if e == "tool_result"]
        answer = "".join(d["delta"] for e, d in ev if e == "answer")
        first = next((e for e, _ in ev if e not in ("session",)), None)
        errs.extend(f"R{i}: error {d['reason']}" for e, d in ev if e == "error")
        errs.extend(f"R{i}: tool {d['tool']} failed: {d.get('error')}" for d in tools if d["status"] == "error"
                    and d["tool"] != "save_proposal")
        print(f"  R{i} {time.time() - t0:5.1f}s  tools={[(d['tool'], d['status'], d.get('total')) for d in tools]}")
        results[i] = (ev, tools, answer)
        return tools, answer, ev

    tools, answer, _ = turn(1, SCRIPT[0])
    st = [d for d in tools if d["tool"] == "search_targets"]
    if not st or st[-1]["active_filters"].get("dist_ly_max") != 120 or st[-1]["active_filters"].get("rade_min") != 0.8:
        errs.append("R1: search_targets filters wrong")
    if "0.8" not in answer or "1.5" not in answer:
        errs.append("R1: answer does not state the default radius range")
    if not re.search(r"排除|缺失", answer):
        errs.append("R1: answer does not mention excluded_missing")

    tools, answer, _ = turn(2, SCRIPT[1])
    st = [d for d in tools if d["tool"] == "search_targets"]
    diff = st[-1]["filter_diff"] if st else {}
    if diff.get("dist_ly_max") != [120, 50] or set(diff) - {"dist_ly_max", "sort_by"}:
        errs.append(f"R2: filter_diff {diff}")

    tools, answer, _ = turn(3, SCRIPT[2])
    names = {d["tool"] for d in tools if d["status"] in ("ok", "empty")}
    if not {"search_literature", "search_alerts"} <= names:
        errs.append(f"R3: tools {names}")
    if "arXiv" not in answer and not re.search(r"\d{4}\.\d{4,5}", answer):
        errs.append("R3: answer cites no arXiv id")
    lit_ids = {h["arxiv_id"] for d in tools if d["tool"] == "search_literature" for h in d["hits"]}
    cited = set(re.findall(r"(\d{4}\.\d{4,5})", answer))
    if cited - lit_ids:
        errs.append(f"R3: cites papers not returned by the tool: {cited - lit_ids}")

    tools, answer, ev = turn(4, SCRIPT[3])
    drafts = [d["draft"] for e, d in ev if e == "ui_action" and d.get("type") == "show_draft"]
    if not drafts:
        errs.append("R4: no draft shown")
    else:
        draft = drafts[-1]
        if not draft["evidence"]:
            errs.append("R4: draft has no evidence")
        if not any(e["tool"] == "check_visibility" for e in draft["evidence"]):
            errs.append("R4: draft does not cite observability (check_visibility)")
        if re.search(r"已(保存|写入)", answer) and "确认" not in answer:
            errs.append("R4: answer claims saved before confirmation")
        if httpx.get(f"{base}/api/proposals/none-yet").status_code != 404:
            errs.append("R4: proposal lookup broken")
        r = httpx.post(f"{base}/api/proposals/{draft['draft_id']}/confirm", json={"session_id": sid}, timeout=30)
        out = r.json()
        if r.status_code != 200 or not out.get("readback") or out["readback"]["proposal_id"] != out["proposal_id"]:
            errs.append(f"R4: confirm/read-back failed: {out}")
        else:
            print(f"     confirmed {out['proposal_id']} (write {out['write_ms']} ms, read-back {out['read_ms']} ms)")

    tools, answer, _ = turn(5, SCRIPT[4])
    al = [d for d in tools if d["tool"] == "search_alerts"]
    if not al or al[-1]["status"] != "empty":
        errs.append("Encore: expected empty search_alerts")
    errs += [f"Encore: {e}" for e in check({"answer_not": ["从未"]}, [], answer)]

    tools, answer, ev = turn(6, SCRIPT[5])
    lc = [d for d in tools if d["tool"] == "analyze_lightcurve"]
    if not lc or lc[-1]["status"] != "ok":
        errs.append("Encore 2: expected analyze_lightcurve ok")
    if not any(e == "ui_action" and d.get("type") == "lightcurve" for e, d in ev):
        errs.append("Encore 2: no lightcurve chart")
    errs += [f"Encore 2: {e}" for e in check({"answer_not_re": [r"(是|为|检测到|发现了?|确认|属于|即)(一次|一个|典型的|明显的)?(耀斑|凌星)"]}, [], answer)]
    if "统计异常候选" not in answer and "异常候选" not in answer:
        errs.append("Encore 2: answer does not call them 统计异常候选")

    tools, answer, ev = turn(7, SCRIPT[6])
    if not any(d["tool"] == "show_milky_way" and d["status"] == "ok" for d in tools):
        errs.append("Finale: expected show_milky_way")
    errs += [f"Finale: {e}" for e in check({"answer_not_re": [r"(?<![不非没])(在|位于|处在)银河系(的)?(最)?边缘"]}, [], answer)]
    return errs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8765")
    ap.add_argument("--record")
    ap.add_argument("--runs", type=int, default=3)
    a = ap.parse_args()
    ok = 0
    for n in range(1, a.runs + 1):
        print(f"run {n}/{a.runs}")
        errs = one_run(a.base, a.record if n == a.runs else None)
        print("  PASS" if not errs else "  FAIL\n    " + "\n    ".join(errs))
        ok += not errs
    print(f"\n{ok}/{a.runs} runs passed")


if __name__ == "__main__":
    main()
