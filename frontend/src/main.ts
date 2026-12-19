import "./style.css";
import { initI18n, isEn, L, planetEn } from "./i18n";
import { renderLightcurve } from "./lightcurve";
import { renderVisibility } from "./visibility";
import { postSSE } from "./sse";
import { createEarthView, type EarthView } from "./earthview";
import { createGalaxyView, type GalaxyView } from "./milkyway";
import { createSolarView, type SolarSnapshot, type SolarView } from "./solar";
import { createSkyView, type SkyView } from "./skyview";
import { createStarMap, type StarMap } from "./starmap";
import { installStaticApi, STATIC } from "./staticApi";

installStaticApi();
initI18n();
if (STATIC) {
  const live = document.querySelector<HTMLButtonElement>('#mode-switch button[data-mode="live"]');
  if (live) {
    live.disabled = true;
    live.title = L("静态站点不含后端，仅支持回放", "The static site has no backend; replay only");
    live.dataset.enTitle = live.title;
  }
}

type Dict = Record<string, any>;

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const chat = $("#chat");
const xray = $("#xray");
const input = $<HTMLTextAreaElement>("#input");
const sendBtn = $<HTMLButtonElement>("#send");
const sky = document.querySelector("#sky") as SVGSVGElement;

const TOOL_LABEL: Dict = {
  search_targets: "目标检索",
  search_literature: "文献检索",
  search_alerts: "周边告警",
  save_proposal: "提案草稿",
  analyze_lightcurve: "光变分析",
  show_solar_system: "太阳系视图",
  show_milky_way: "银河系视图",
  check_visibility: "可观测性",
};
const TOOL_LABEL_EN: Dict = {
  search_targets: "Target Search",
  search_literature: "Literature Search",
  search_alerts: "Nearby Alerts",
  save_proposal: "Proposal Draft",
  analyze_lightcurve: "Light Curve Analysis",
  show_solar_system: "Solar System View",
  show_milky_way: "Milky Way View",
  check_visibility: "Observability",
};
const toolLabel = (t: string) => ((isEn ? TOOL_LABEL_EN : TOOL_LABEL)[t] || t);
const METHOD_ZH: Dict = {
  Transit: "凌星", "Radial Velocity": "视向速度", Microlensing: "微引力透镜", Imaging: "直接成像",
  "Transit Timing Variations": "凌星计时", "Eclipse Timing Variations": "食变计时", Astrometry: "天体测量",
  "Orbital Brightness Modulation": "轨道亮度调制", "Pulsar Timing": "脉冲星计时",
  "Pulsation Timing Variations": "脉动计时", "Disk Kinematics": "盘运动学",
};
const SORT_LABEL_EN: Dict = {
  "按距离由近到远": "sorted by distance, nearest first",
  "按平衡温度与地球（255 K）的差值由小到大": "sorted by closeness of equilibrium temperature to Earth (255 K)",
  "按半径与地球（1 R⊕）的差值由小到大": "sorted by closeness of radius to Earth (1 R⊕)",
};
const GROUP_LABEL_EN: Dict = {
  发现方法: "discovery method",
  发现年份: "discovery year",
  "宿主星（行星数最多）": "host star (most planets)",
  "距离（光年）": "distance (light-years)",
  "半径（地球半径）": "radius (Earth radii)",
  "平衡温度（K）": "equilibrium temperature (K)",
};
const FIELD_NAME_EN: Dict = {
  距离: "distance", 半径: "radius", 平衡温度: "equilibrium temperature",
  发现方法: "discovery method", 发现年份: "discovery year", "宿主星（行星数最多）": "host star",
};
const fieldNameEn = (zh: string) => (FIELD_NAME_EN[zh] ? FIELD_NAME_EN[zh][0].toUpperCase() + FIELD_NAME_EN[zh].slice(1) : zh);
const PRIO_LABEL: Dict = isEn ? { high: "High", medium: "Medium", low: "Low" } : { high: "高", medium: "中", low: "低" };
const prioLabel = (p: string) => PRIO_LABEL[p] || p;
const hitsText = (n: number) => (isEn ? `${n} ${n === 1 ? "hit" : "hits"}` : `命中 ${n}`);
const DISCLAIMER_EN = "This proposal is only a description of an observation candidate; saving it does not mean telescope time has been scheduled.";
const disclaimerText = (s?: string) => {
  if (!isEn) return s || "保存提案不代表已安排望远镜观测。";
  const hasHan = [...String(s || "")].some((ch) => { const c = ch.codePointAt(0)!; return c >= 0x4e00 && c <= 0x9fff; });
  return s && !hasHan ? s : DISCLAIMER_EN;
};
const FUSION_EN: Record<string, string> = { "应用层合并（RRF 公式 1/(60+名次)）": "Application-layer merge (RRF formula 1/(60+rank))" };
const fusionLabel = (s?: string) => (isEn ? FUSION_EN[String(s || "")] || s || "" : s || "");
const DEMO_ZH = [
  "帮我找距离地球 120 光年以内、大小接近地球的行星",
  "范围缩小到 50 光年以内，按平衡温度接近地球排序",
  "TRAPPIST-1 e 有哪些相关研究？它附近有异常事件吗？",
  "整理一份观测提案并保存",
  "TOI-700 d 附近有异常事件吗？",
  "分析 TRAPPIST-1 e 宿主星的光变，有没有异常的亮度变化？",
  "TRAPPIST-1 e 在兴隆站什么时候能观测？哪个季节最好？",
];
const DEMO_EN = [
  "Find planets within 120 light-years of Earth that are close to Earth's size",
  "Narrow the range to 50 light-years and sort by equilibrium temperature closest to Earth's",
  "What research is there on TRAPPIST-1 e? Are there any alerts near it?",
  "Compile an observation proposal and save it",
  "Are there any alerts near TOI-700 d?",
  "Analyze the light curve of TRAPPIST-1 e's host star — are there any unusual brightness changes?",
  "When can TRAPPIST-1 e be observed from Xinglong Station? Which season is best?",
];
const DEMO = isEn ? DEMO_EN : DEMO_ZH;
const REPLAY_TURN_EN: Record<string, string> = {
  "帮我找距离地球 120 光年以内、大小接近地球的行星": DEMO_EN[0],
  "范围缩小到 50 光年以内，按平衡温度接近地球排序": DEMO_EN[1],
  "TRAPPIST-1 e 有哪些相关研究？它附近有异常事件吗？": DEMO_EN[2],
  "整理一份观测提案并保存": DEMO_EN[3],
  "TOI-700 d 附近有异常事件吗？": DEMO_EN[4],
  "分析 TRAPPIST-1 e 宿主星的光变，有没有异常的亮度变化？": DEMO_EN[5],
  "太阳系在银河系的什么位置？太阳是怎么绕银河系转的？": "Where is the Solar System in the Milky Way? How does the Sun orbit the galaxy?",
  "TRAPPIST-1 e 在兴隆站什么时候能观测？哪个季节最好？": DEMO_EN[6],
};

let sessionId = localStorage.getItem("sw_session") || "";
let mode = "live";
let busy = false;
let skyTargets: Dict[] = [];
let skyDimmed = new Set<string>();
let skyFocus: Dict | null = null;
const cards = new Map<string, HTMLElement>();

// ---------- helpers ----------
const esc = (s: any) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const fmt = (v: any, d = 1) => (v === null || v === undefined ? "—" : typeof v === "number" ? v.toFixed(d) : esc(v));
const el = (html: string) => {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
const scrollChat = () => (chat.scrollTop = chat.scrollHeight);

function md(text: string): string {
  let h = esc(text);
  h = h.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  h = h.replace(/`([^`]+)`/g, "<code>$1</code>");
  h = h.replace(/\[(ev_\d{4})\]/g, '<a class="evref" data-ev="$1">$1</a>');
  h = h.replace(/arXiv[:：]\s?(\d{4}\.\d{4,5})/g, '<a href="https://arxiv.org/abs/$1" target="_blank">arXiv:$1</a>');
  h = h.replace(/^#{1,4}\s*(.+)$/gm, "<b>$1</b>");
  h = h.replace(/^\s*[-*]\s+(.+)$/gm, "<li>$1</li>");
  h = h.replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul>${m}</ul>`);
  return h.replace(/\n/g, "<br>").replace(/<\/li><br>/g, "</li>").replace(/<ul><br>/g, "<ul>");
}

// ---------- chat ----------
function addUser(text: string) {
  chat.append(el(`<div class="msg user"><div class="bubble">${esc(text)}</div></div>`));
  scrollChat();
}
function addAssistant() {
  const m = el(`<div class="msg bot"><div class="steps"></div><div class="bubble"><span class="typing">${L("思考中…", "Thinking…")}</span></div><div class="attach"></div></div>`);
  chat.append(m);
  scrollChat();
  return m;
}

function setTargetPill(name: string | null) {
  const p = $("#target-pill");
  p.textContent = isEn ? `Current target: ${name || "not set"}` : `当前目标：${name || "未设定"}`;
  p.classList.toggle("muted", !name);
}
function setModePill(m: string) {
  mode = m;
  document.querySelectorAll<HTMLElement>("#mode-switch button").forEach((b) => {
    b.classList.toggle("on", b.dataset.mode === m);
    b.classList.toggle("replay", b.dataset.mode === "replay" && m === "replay");
  });
  renderSuggest();
}

async function switchMode(m: string) {
  if (m === mode || busy) return;
  const r = await fetch("/api/mode", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: m }),
  }).then((r) => r.json());
  setModePill(r.mode);
  $("#reset").click();
}
document.querySelectorAll<HTMLElement>("#mode-switch button").forEach((b) => b.addEventListener("click", () => void switchMode(b.dataset.mode!)));

const sent: string[] = []; // messages sent in this conversation, in order
let suggestList: string[] = DEMO;

async function renderSuggest() {
  suggestList = DEMO;
  if (mode === "replay") {
    const h = await fetch("/api/health").then((r) => r.json());
    const info = await fetch(`/api/replay/${h.scene}`).then((r) => r.json());
    const turns: string[] = info.turns || [];
    suggestList = turns.length ? turns.map((s) => (isEn ? REPLAY_TURN_EN[s] || s : s)) : DEMO;
  }
  const box = $("#suggest");
  box.innerHTML = suggestList.map((s) => `<button class="chip">${esc(s)}</button>`).join("");
  box.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { ($("#more") as HTMLDetailsElement).open = false; send(b.textContent || ""); }));
  renderNext();
  if (!chat.children.length || chat.querySelector(".intro")) renderIntro();
}

/** "下一步": the first demo line (or recorded round) not asked yet in this conversation. */
function renderNext() {
  const box = $("#next");
  const next = mode === "replay" ? suggestList[sent.length] : suggestList.find((s) => !sent.includes(s));
  box.innerHTML = sent.length && next ? `<button class="next-btn" title="${esc(next)}"><span>${L("下一步", "Next")}</span>${esc(next)}</button>` : "";
  box.querySelector("button")?.addEventListener("click", () => send(next!));
}

function renderIntro() {
  const cards = mode === "replay"
    ? [[suggestList[0], L("回放第 1 轮", "Replay round 1")]]
    : isEn
      ? [[DEMO[0], "Filter candidates"], ["Break down planets within 50 light-years by discovery method", "Catalog stats"], ["Take me to the Solar System and show me where Saturn is", "Solar System"]]
      : [[DEMO[0], "筛选候选"], ["50 光年内的行星按发现方法统计", "全库统计"], ["帮我定位到太阳系，看看土星在哪", "太阳系"]];
  chat.innerHTML = `<div class="intro"><div class="eyebrow">${L("观测实验室 · 观测目标调研", "OBSERVATION LAB · TARGET RESEARCH")}</div>
    <h1>${mode === "replay" ? L("回看一次观测调研", "Replay an observation study") : L("从哪颗行星开始？", "Which planet shall we start with?")}</h1>
    <p>${mode === "replay" ? L("按录制逐轮播放检索与草稿，不连接模型和 ES。", "Plays recorded rounds of searches and drafts without the model or ES.") : L("筛选观测目标，核对文献与天区告警，再把证据整理成可回查的提案。", "Filter observation targets, cross-check literature and sky alerts, then turn the evidence into a proposal you can trace.")}</p>
    <div class="cards">${cards.map(([t, k]) => `<button class="card-q" data-q="${esc(t)}"><small>${esc(k)}</small>${esc(t)}<b>›</b></button>`).join("")}</div></div>`;
  chat.querySelectorAll<HTMLElement>(".card-q").forEach((b) => b.addEventListener("click", () => send(b.dataset.q!)));
}

async function send(text: string) {
  text = text.trim();
  if (!text || busy) return;
  busy = true;
  sendBtn.disabled = true;
  input.value = "";
  chat.querySelector(".intro")?.remove();
  sent.push(text);
  $("#next").innerHTML = "";
  addUser(text);
  const bot = addAssistant();
  const bubble = bot.querySelector(".bubble") as HTMLElement;
  const steps = bot.querySelector(".steps") as HTMLElement;
  const attach = bot.querySelector(".attach") as HTMLElement;
  let answer = "";
  const record = new URLSearchParams(location.search).get("record");
  try {
    await postSSE(`/api/chat${record ? `?record=${encodeURIComponent(record)}` : ""}`, { session_id: sessionId || null, message: text }, (event, data) => {
      switch (event) {
        case "session":
          sessionId = data.session_id;
          localStorage.setItem("sw_session", sessionId);
          setModePill(data.mode);
          break;
        case "context":
          xray.prepend(renderContext(data));
          break;
        case "tool_start":
          steps.append(el(`<div class="step" data-call="${esc(data.call_id)}">⟳ ${esc(toolLabel(data.tool))} <code>${esc(data.tool)}</code></div>`));
          startCard(data);
          break;
        case "tool_result":
          finishStep(steps, data);
          finishCard(data);
          attachResult(attach, data);
          break;
        case "ui_action":
          uiAction(data, attach);
          break;
        case "state":
          setTargetPill(data.current_target);
          break;
        case "answer":
          answer += data.delta;
          bubble.innerHTML = md(answer);
          break;
        case "error":
          bot.append(el(`<div class="err">⚠ ${esc(data.reason)}</div>`));
          break;
        case "done":
          if (!answer) bubble.innerHTML = `<span class="muted">${L("（无文字回答）", "(No text reply)")}</span>`;
          if (data.current_target !== undefined) setTargetPill(data.current_target);
          break;
      }
      scrollChat();
    });
  } catch (e: any) {
    const msg = isEn
      ? `Failed to connect to the backend: ${esc(e.message || e)}. Press Ctrl+Shift+R to switch to replay mode.`
      : `连接后端失败：${esc(e.message || e)}。可按 Ctrl+Shift+R 切换到回放模式。`;
    bot.append(el(`<div class="err">⚠ ${msg}</div>`));
  } finally {
    busy = false;
    sendBtn.disabled = false;
    renderNext();
    input.focus();
  }
}

function finishStep(steps: HTMLElement, d: Dict) {
  const s = steps.querySelector(`[data-call="${CSS.escape(d.call_id)}"]`);
  if (!s) return;
  const icon = d.status === "error" ? "✕" : "✓";
  const txt = d.status === "error" ? L("失败", "Failed") : d.status === "pending_confirmation" ? L("待确认", "Pending") : hitsText(d.total);
  s.innerHTML = `${icon} ${esc(toolLabel(d.tool))} <code>${esc(d.tool)}</code> · ${txt}${d.evidence_id ? ` · <a class="evref" data-ev="${d.evidence_id}">${d.evidence_id}</a>` : ""}`;
  s.classList.add(d.status === "error" ? "bad" : "good");
}

function attachResult(box: HTMLElement, d: Dict) {
  if (d.status === "error") return;
  if (d.tool === "search_targets" && d.hits?.length) {
    const rows = d.hits
      .map(
        (h: Dict) => `<tr data-name="${esc(h.pl_name)}"><td><b>${esc(h.pl_name)}</b></td><td>${fmt(h.dist_ly)}</td><td>${fmt(h.pl_rade, 2)}</td><td>${fmt(h.pl_eqt, 0)}</td><td class="muted disc">${esc(isEn ? h.discoverymethod || "" : METHOD_ZH[h.discoverymethod] || h.discoverymethod || "")} ${esc(h.disc_year || "")}</td><td><a href="${esc(h.source_url)}" target="_blank">NASA</a></td></tr>`,
      )
      .join("");
    const sortLabel = isEn ? SORT_LABEL_EN[d.sort_label] || d.sort_label : d.sort_label;
    const rhead = isEn
      ? `Candidates ${d.returned}/${d.total} · ${esc(sortLabel)} · ${d.excluded_missing} excluded for missing fields <span class="muted">(click a row to set it as the current target)</span>`
      : `候选 ${d.returned}/${d.total} · ${esc(sortLabel)} · 因字段缺失排除 ${d.excluded_missing} 颗 <span class="muted">（点行设为当前目标）</span>`;
    const cols = isEn
      ? ["Planet", "Distance ly", "Radius R⊕", "T<sub>eq</sub> K", "Discovery", "Source"]
      : ["行星", "距离 ly", "半径 R⊕", "T<sub>eq</sub> K", "发现", "来源"];
    const t = el(`<div class="result"><div class="rhead">${rhead}</div>
      <table class="tbl"><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`);
    t.querySelectorAll("tr[data-name]").forEach((tr) => tr.addEventListener("click", () => pickTarget((tr as HTMLElement).dataset.name!)));
    box.append(t);
  }
  if (d.tool === "search_targets" && d.groups) box.append(renderGroups(d.groups, d.total));
  if (d.tool === "search_targets" && d.names_not_found?.length) {
    box.append(el(`<div class="result"><div class="rhead">${L("星表中没有找到：", "Not found in the catalog: ")}${esc(d.names_not_found.join(isEn ? ", " : "、"))}</div></div>`));
  }
  if (d.tool === "search_literature" && d.hits?.length) {
    box.append(
      el(`<div class="result"><div class="rhead">${L("文献", "Literature")} · ${esc(fusionLabel(d.fusion_label))}</div><ol class="papers">${d.hits
        .map((p: Dict) => `<li><a href="${esc(p.url)}" target="_blank">arXiv:${esc(p.arxiv_id)}</a> ${esc(p.title)} <span class="muted">${esc(p.year)}</span></li>`)
        .join("")}</ol></div>`),
    );
  }
  if (d.tool === "search_alerts") {
    const rows = (d.hits || [])
      .map(
        (a: Dict) => `<tr><td>${esc(String(a.time).slice(0, 10))}</td><td>${fmt(a.sep_arcsec)}″</td><td>${fmt(a.mag, 2)} ${esc(a.band)}</td><td>${esc(a.event_type || L("未分类", "Unclassified"))}</td><td><a href="${esc(a.source_url)}" target="_blank">${esc(a.object_id)}</a></td></tr>`,
      )
      .join("");
    const rhead = isEn
      ? `Nearby alerts · center ${esc(d.target)} · radius ${d.radius_arcmin}′ · ${d.total} alerts / ${d.distinct_objects} objects`
      : `周边告警 · 中心 ${esc(d.target)} · 角半径 ${d.radius_arcmin}′ · ${d.total} 条 / ${d.distinct_objects} 个天体`;
    const cols = isEn ? ["Time", "Separation", "Mag", "Type", "Source"] : ["时间", "角距离", "星等", "类型", "来源"];
    box.append(
      el(`<div class="result"><div class="rhead">${rhead}</div>
      ${d.total ? `<div class="years">${Object.entries(d.by_year || {}).map(([y, n]) => `<span>${y}: ${n}</span>`).join("")}</div>
      <table class="tbl"><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>` : `<div class="muted">${L("查询范围：", "Query range: ")}${esc(d.searched)}</div>`}</div>`),
    );
  }
}

/** Aggregation over all hits: horizontal bars, value at the bar end (one series → no legend). */
function renderGroups(g: Dict, total: number) {
  const max = Math.max(1, ...g.buckets.map((b: Dict) => b.count));
  const rows = g.buckets
    .map(
      (b: Dict) => `<div class="gb-row" title="${esc(isEn ? `${b.key}: ${b.count}` : `${b.key}：${b.count} 颗`)}"><span class="gb-key">${esc(g.by === "method" && !isEn ? METHOD_ZH[b.key] || b.key : b.key)}</span>
        <span class="gb-bar"><i style="width:${Math.max(0.6, (100 * b.count) / max).toFixed(1)}%"></i></span><span class="gb-val">${b.count}</span></div>`,
    )
    .join("");
  const base = g.label.replace(/（.*$/, "");
  const glabel = isEn ? GROUP_LABEL_EN[g.label] || g.label : g.label;
  const note = isEn
    ? String(g.note || "").replace("统计覆盖全部命中", "counts cover all hits").replace("（宿主星只列行星数最多的 15 个）", " (top 15 host stars by planet count)")
    : g.note;
  const rhead = isEn
    ? `By ${esc(glabel)} · ${total} total · ${esc(note)}${g.missing ? ` · ${g.missing} excluded for missing ${esc((FIELD_NAME_EN[base] || base).toLowerCase())} data` : ""}`
    : `按${esc(glabel)}统计 · 共 ${total} 颗 · ${esc(note)}${g.missing ? ` · 缺${esc(base)}数据 ${g.missing} 颗未计入` : ""}`;
  return el(`<div class="result"><div class="rhead">${rhead}</div>
    <div class="gb">${rows}</div></div>`);
}

async function pickTarget(name: string) {
  if (!sessionId) return;
  const r = await fetch(`/api/session/${sessionId}/target`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const d = await r.json();
  if (!r.ok) return alert(d.detail);
  setTargetPill(d.current_target);
  if (d.focus) uiAction(d.focus);
}

// ---------- draft / proposal ----------
function showDraft(box: HTMLElement, draft: Dict) {
  const card = el(`<div class="draft">
    <div class="dhead">${L(`观测提案草稿 · 第 ${draft.version || 1} 版`, `Observation proposal draft · version ${draft.version || 1}`)} <span class="prio ${esc(draft.priority)}">${esc(prioLabel(draft.priority))}</span></div>
    <div class="kv"><span>${L("目标", "Target")}</span><b>${esc(draft.target)}</b></div>
    <div class="kv"><span>${L("坐标", "Coordinates")}</span>RA ${fmt(draft.ra, 4)}°, Dec ${fmt(draft.dec, 4)}° <span class="muted">${L("（取自 exoplanets 索引）", "(from the exoplanets index)")}</span></div>
    <div class="kv"><span>${L("理由", "Rationale")}</span><div>${md(draft.rationale)}</div></div>
    <div class="kv"><span>${L("证据", "Evidence")}</span><div>${draft.evidence.map((e: Dict) => `<div class="evline"><a class="evref" data-ev="${e.evidence_id}">${e.evidence_id}</a> ${esc(e.tool)} · ${hitsText(e.total)} · ${esc(e.sources.join(", "))}</div>`).join("")}</div></div>
    <div class="disclaimer">${esc(disclaimerText(draft.disclaimer))}</div>
    <div class="actions"><button class="confirm">${L("确认保存", "Confirm & save")}</button><button class="ghost cancel">${L("取消", "Cancel")}</button></div>
    <div class="dresult"></div>
  </div>`);
  const res = card.querySelector(".dresult") as HTMLElement;
  const btns = card.querySelectorAll("button");
  card.querySelector(".confirm")!.addEventListener("click", async () => {
    btns.forEach((b) => ((b as HTMLButtonElement).disabled = true));
    res.innerHTML = `<span class="muted">${L("写入中（refresh=wait_for）…", "Writing (refresh=wait_for)…")}</span>`;
    const r = await fetch(`/api/proposals/${draft.draft_id}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId }),
    });
    const d = await r.json();
    if (!r.ok) {
      res.innerHTML = `<div class="err">${L("写入失败：", "Write failed: ")}${esc(d.detail)}</div>`;
      return;
    }
    const doc = d.readback;
    const savedLine = isEn
      ? `✓ Saved to <code>logs-starwarp.proposals-default</code>, proposal ID <b>${esc(d.proposal_id)}</b>${d.already_saved ? " (previously saved, not written again)" : ` (write ${d.write_ms} ms)`}<br>
         ✓ Read back by ID: 1 hit (${d.read_ms} ms)${d.mode === "replay" ? ` <span class="tag replay">${L("回放", "Replay")}</span>` : ""}:`
      : `✓ 已写入 <code>logs-starwarp.proposals-default</code>，提案 ID <b>${esc(d.proposal_id)}</b>${d.already_saved ? "（此前已保存，未重复写入）" : `（写入 ${d.write_ms} ms）`}<br>
         ✓ 按 ID 回查命中 1 条（${d.read_ms} ms）${d.mode === "replay" ? ' <span class="tag replay">回放</span>' : ""}：`;
    res.innerHTML = doc
      ? `<div class="saved">${savedLine}</div>
         <button class="ghost mini export">${L("导出 Markdown", "Export Markdown")}</button>
         <details open><summary>${L("回查到的文档", "Document read back")}</summary><pre>${esc(JSON.stringify(doc, null, 2))}</pre></details>
         <details><summary>${L("回查查询", "Read-back query")}</summary><pre>${esc(JSON.stringify(d.readback_query, null, 2))}</pre></details>`
      : `<div class="err">${L(`已写入（${esc(d.proposal_id)}）但未能回查到文档`, `Written (${esc(d.proposal_id)}) but the document could not be read back`)}</div>`;
    res.querySelector(".export")?.addEventListener("click", () => downloadProposal(doc));
    scrollChat();
  });
  card.querySelector(".cancel")!.addEventListener("click", async () => {
    btns.forEach((b) => ((b as HTMLButtonElement).disabled = true));
    await fetch(`/api/proposals/${draft.draft_id}?session_id=${sessionId}`, { method: "DELETE" });
    res.innerHTML = `<span class="muted">${L("已取消，未写入任何数据。", "Cancelled; nothing was written.")}</span>`;
  });
  box.append(card);
}

// ---------- evidence panel ----------
function startCard(d: Dict) {
  const c = el(`<div class="card pending">
    <div class="chead"><b>${esc(toolLabel(d.tool))}</b> <code>${esc(d.tool)}</code><span class="spacer"></span><span class="status">${L("执行中…", "Running…")}</span></div>
    <div class="args">${renderArgs(d.args || {}, {})}</div>
    <div class="cbody"></div></div>`);
  cards.set(d.call_id, c);
  xray.prepend(c);
}

function renderArgs(args: Dict, diff: Dict) {
  const keys = Object.keys(args);
  if (!keys.length) return `<span class="muted">${L("（无参数，使用当前目标）", "(no arguments, uses the current target)")}</span>`;
  return keys
    .map((k) => {
      const changed = k in diff;
      return `<span class="arg ${changed ? "changed" : ""}">${esc(k)}=<b>${esc(JSON.stringify(args[k]))}</b></span>`;
    })
    .join(" ");
}

function finishCard(d: Dict) {
  const c = cards.get(d.call_id);
  if (!c) return;
  c.classList.remove("pending");
  c.classList.add(d.status === "error" ? "error" : "done");
  const st = c.querySelector(".status") as HTMLElement;
  const modeTag = `<span class="tag ${d.mode === "replay" ? "replay" : "live"}">${d.mode === "replay" ? L("回放", "Replay") : L("实时", "Live")}</span>`;
  st.innerHTML =
    d.status === "error"
      ? `${L("失败", "Failed")} ${modeTag}`
      : `${d.evidence_id ? `<b class="evid" id="${d.evidence_id}">${d.evidence_id}</b> · ` : ""}${d.status === "pending_confirmation" ? L("待用户确认", "Awaiting user confirmation") : hitsText(d.total)} · ${d.took_ms} ms ${modeTag}`;
  const body = c.querySelector(".cbody") as HTMLElement;
  const parts: string[] = [];
  if (d.status === "error") parts.push(`<div class="err">${esc(d.error)}</div>`);
  const diff = d.filter_diff || {};
  if (d.active_filters) {
    c.querySelector(".args")!.innerHTML = `<span class="muted">${L("生效条件：", "Active filters: ")}</span>${renderArgs(d.active_filters, diff)}`;
  }
  if (Object.keys(diff).length) {
    parts.push(`<div class="diff">${L("条件变化：", "Filter changes: ")}${Object.entries(diff).map(([k, [a, b]]: any) => `<span class="changed">${esc(k)}: ${esc(a ?? "—")} → ${esc(b ?? "—")}</span>`).join(" ")}</div>`);
  }
  if (d.searched) parts.push(`<div class="searched"><span class="muted">${L("查询范围", "Query range")}</span> ${esc(d.searched)}</div>`);
  if (d.excluded_missing !== undefined) {
    const byField = Object.fromEntries(Object.entries(d.excluded_missing_by_field || {}).map(([k, v]) => [isEn ? fieldNameEn(k) : k, v]));
    parts.push(`<div class="searched"><span class="muted">${L("缺失排除", "Excluded (missing)")}</span> ${d.excluded_missing} ${L("颗", "planets")} ${esc(JSON.stringify(byField))}</div>`);
  }
  if (d.sources?.length) parts.push(`<div class="searched"><span class="muted">${L("来源", "Sources")}</span> ${esc(d.sources.join(", "))}</div>`);
  if (d.fusion_label) parts.push(`<div class="searched"><span class="muted">${L("融合", "Fusion")}</span> ${esc(fusionLabel(d.fusion_label))}</div>`);
  if (d.compare) parts.push(renderCompare(d.compare));
  if (d.query) parts.push(`<details><summary>${L("实际执行的 ES 查询", "ES query actually executed")}</summary><pre>${esc(JSON.stringify(d.query, null, 2))}</pre></details>`);
  body.innerHTML = parts.join("");
}

function renderCompare(cmp: Dict) {
  const onlyH = new Set<string>(cmp.only_in_hybrid);
  const onlyK = new Set<string>(cmp.only_in_keyword);
  const col = (title: string, list: Dict[], only: Set<string>) =>
    `<div class="ccol"><div class="ctitle">${title}</div><ol>${list
      .map((p) => `<li class="${only.has(p.arxiv_id) ? "uniq" : ""}"><a href="${esc(p.url)}" target="_blank">${esc(p.arxiv_id)}</a> ${esc(p.title.slice(0, 70))}</li>`)
      .join("")}</ol></div>`;
  return `<details class="compare" open><summary>${L("关键词 vs 混合（RRF）前 5 条对比 · 高亮为仅一侧出现", "Top 5: keyword-only vs hybrid (RRF) · highlighted = appears on one side only")}</summary><div class="cgrid">${col(L("纯关键词", "Keyword only"), cmp.keyword, onlyK)}${col(L("混合 RRF", "Hybrid RRF"), cmp.hybrid, onlyH)}</div></details>`;
}

// ---------- visuals: 3D map, sky image, 2D fallback (需求 10) ----------
let starMap: StarMap | null = null;
let skyView: SkyView | null = null;
let solarView: SolarView | null = null;
let earthView: EarthView | null = null;
let galaxyView: GalaxyView | null = null;
let galaxyLoaded = false;
let solarLoaded = false;
let currentTab = "sky2d";
const captions: Dict = { map3d: "", skyimg: "", sky2d: "", solar: "",
  galaxy: "",
  earth: L("从地球看出去的天空 · 底图 Mellinger 全天彩色巡天（CDS hips2fits）· 彩色小点为已知系外行星系统 · 拖动转向、滚轮缩放", "The sky as seen from Earth · Mellinger all-sky colour survey base map (CDS hips2fits) · coloured dots are known exoplanet systems · drag to turn, scroll to zoom") };

function showTab(tab: string) {
  if (tab === "map3d" && !starMap) tab = "sky2d";
  if (tab === "solar" && !solarView) tab = "sky2d";
  if (tab === "earth" && !earthView) tab = "sky2d";
  if (tab === "galaxy" && !galaxyView) tab = "sky2d";
  if (tab === "skyimg" && !skyView) tab = starMap ? "map3d" : "sky2d";
  currentTab = tab;
  document.querySelectorAll<HTMLElement>(".viz-stage .pane").forEach((p) => p.classList.toggle("on", p.id === tab));
  document.querySelectorAll<HTMLElement>(".viz-tabs .tab").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  $("#viz-caption").textContent = captions[tab] || "";
  if (tab === "map3d") starMap?.resize();
  if (tab === "earth") earthView?.resize();
  if (tab === "galaxy") {
    galaxyView?.resize();
    if (!galaxyLoaded) void loadGalaxy();
  }
  if (tab === "solar") {
    solarView!.resize();
    if (!solarLoaded) void loadSolar();
  }
}
const setCaption = (tab: string, text: string) => {
  captions[tab] = text;
  if (currentTab === tab) $("#viz-caption").textContent = text;
};

function solarCaption(s: SolarSnapshot) {
  return isEn
    ? `Solar System · ${s.epoch.slice(0, 16).replace("T", " ")} UTC · Astropy built-in ephemeris · distances and sizes compressed, illustrative only · textures Solar System Scope (CC BY 4.0)`
    : `太阳系 · ${s.epoch.slice(0, 16).replace("T", " ")} UTC · Astropy 内置星历 · 距离与大小经压缩、仅为示意 · 贴图 Solar System Scope（CC BY 4.0）`;
}
async function loadSolar() {
  try {
    const s: SolarSnapshot = await fetch("/api/solar").then((r) => r.json());
    solarLoaded = true;
    solarView?.show(s);
    setCaption("solar", solarCaption(s));
  } catch {
    setCaption("solar", L("太阳系数据加载失败", "Failed to load solar system data"));
  }
}

async function loadGalaxy() {
  try {
    const [f, s] = await Promise.all([fetch("/api/milkyway").then((r) => r.json()), fetch("/api/solar").then((r) => r.json())]);
    galaxyLoaded = true;
    galaxyView?.show(f, s);
  } catch {
    setCaption("galaxy", L("银河系数据加载失败", "Failed to load Milky Way data"));
  }
}

async function initVisuals() {
  galaxyView = createGalaxyView($("#galaxy"), (t) => setCaption("galaxy", t));
  if (!galaxyView) (document.querySelector('[data-tab="galaxy"]') as HTMLElement).style.display = "none";
  solarView = createSolarView($("#solar"), (name) => setCaption("solar", isEn ? `${name} · click another body to switch, drag to rotate` : `${name} · 点击其他天体切换，拖动可旋转`));
  if (!solarView) (document.querySelector('[data-tab="solar"]') as HTMLElement).style.display = "none";
  starMap = createStarMap($("#map3d"), (name) => pickTarget(name));
  earthView = createEarthView($("#earth"));
  if (!earthView) (document.querySelector('[data-tab="earth"]') as HTMLElement).style.display = "none";
  if (starMap) {
    fetch("/api/starmap")
      .then((r) => r.json())
      .then((d) => {
        starMap!.setHosts(d.hosts);
        earthView?.setHosts(d.hosts);
        galaxyView?.setHosts(d.hosts);
        setCaption("map3d", L(`背景：${d.hosts.length} 个已知系外行星系统（真实赤经、赤纬、距离）· 可拖动旋转、点选候选`, `Background: ${d.hosts.length} known exoplanet systems (true RA, Dec, distance) · drag to rotate, click a candidate`));
      })
      .catch(() => setCaption("map3d", L("背景星点加载失败", "Failed to load background stars")));
  } else {
    (document.querySelector('[data-tab="map3d"]') as HTMLElement).style.display = "none";
  }
  showTab(starMap ? "map3d" : "sky2d");
  skyView = createSkyView($("#skyimg"), (t) => setCaption("skyimg", t));
  if (skyFocus) skyView.goto(skyFocus.target, skyFocus.ra, skyFocus.dec);
  else setCaption("skyimg", L("设定当前目标后显示其天区影像（DSS2）", "Set a current target to see its sky image (DSS2)"));
}
document.querySelectorAll<HTMLElement>(".viz-tabs .tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab!)));

function uiAction(a: Dict, attach?: HTMLElement) {
  if (a.type === "highlight") {
    skyTargets = a.targets;
    skyDimmed = new Set(a.dimmed);
    drawSky();
    starMap?.highlight(a.targets as any, a.dimmed, a.radius_ly);
    earthView?.highlight(a.targets as any);
    setCaption("map3d", L(`${a.targets.length} 个候选高亮${a.dimmed.length ? ` · ${a.dimmed.length} 个被新条件排除（弱化显示）` : ""} · 可点选`, `${a.targets.length} candidates highlighted${a.dimmed.length ? ` · ${a.dimmed.length} excluded by the new filter (dimmed)` : ""} · clickable`));
    showTab("map3d");
  } else if (a.type === "focus") {
    // One focus event drives the pill, the 3D camera, the sky image and the 2D map (需求 10.4)
    skyFocus = a;
    setTargetPill(a.target);
    setFocusStrip(a);
    drawSky();
    starMap?.focus(a as any);
    earthView?.focus(a as any);
    skyView?.goto(a.target, a.ra, a.dec);
  } else if (a.type === "alerts") {
    if (skyView) {
      skyView.showAlerts(a.center, a.radius_arcmin, a.objects || []);
      showTab("skyimg");
    }
  } else if (a.type === "milkyway") {
    if (galaxyView) {
      galaxyLoaded = true;
      galaxyView.show(a as any);
      showTab("galaxy");
    }
  } else if (a.type === "solar") {
    if (solarView) {
      solarLoaded = true;
      solarView.show(a as SolarSnapshot);
      setCaption("solar", solarCaption(a as SolarSnapshot) + (a.focus ? L(` · 聚焦${a.focus}`, ` · focus on ${planetEn(a.focus)}`) : ""));
      setFocusStrip(null, true);
      showTab("solar");
    }
  } else if (a.type === "visibility" && attach) {
    attach.append(renderVisibility(a));
  } else if (a.type === "lightcurve" && attach) {
    attach.append(renderLightcurve(a));
  } else if (a.type === "show_draft" && attach) {
    showDraft(attach, a.draft);
  }
}

function drawSky() {
  const x = (ra: number) => 360 - ra; // east to the left, as on the sky
  const y = (dec: number) => 90 - dec;
  let s = `<rect x="0" y="0" width="360" height="180" class="skybg"/>`;
  for (let ra = 0; ra <= 360; ra += 60) s += `<line x1="${x(ra)}" y1="0" x2="${x(ra)}" y2="180" class="grid"/><text x="${x(ra) + 1}" y="178" class="glabel">${ra / 15}h</text>`;
  for (let dec = -60; dec <= 60; dec += 30) s += `<line x1="0" y1="${y(dec)}" x2="360" y2="${y(dec)}" class="grid"/><text x="1" y="${y(dec) - 1}" class="glabel">${dec}°</text>`;
  s += `<line x1="0" y1="${y(-31)}" x2="360" y2="${y(-31)}" class="ztf"/><text x="300" y="${y(-31) + 6}" class="glabel">${L("ZTF 南限", "ZTF south limit")}</text>`;
  for (const t of skyTargets) {
    const focus = skyFocus && skyFocus.target === t.pl_name;
    s += `<circle cx="${x(t.ra)}" cy="${y(t.dec)}" r="${focus ? 3.2 : 2}" class="star ${focus ? "focus" : ""}"><title>${esc(t.pl_name)} · ${fmt(t.dist_ly)} ly</title></circle>`;
  }
  if (skyFocus) {
    s += `<circle cx="${x(skyFocus.ra)}" cy="${y(skyFocus.dec)}" r="7" class="ring"/><text x="${x(skyFocus.ra) + 8}" y="${y(skyFocus.dec) + 3}" class="flabel">${esc(skyFocus.target)}</text>`;
  }
  sky.innerHTML = s;
  setCaption("sky2d", skyTargets.length
    ? L(`${skyTargets.length} 个候选${skyDimmed.size ? ` · ${skyDimmed.size} 个被新条件排除` : ""} · 虚线为 ZTF 南限`, `${skyTargets.length} candidates${skyDimmed.size ? ` · ${skyDimmed.size} excluded by the new filter` : ""} · dashed line = ZTF southern limit`)
    : L("赤经-赤纬平面示意", "Schematic RA–Dec plane"));
}

// ---------- misc ----------
document.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest(".evref") as HTMLElement | null;
  if (!a) return;
  const t = document.getElementById(a.dataset.ev!);
  if (t) {
    const card = t.closest(".card") as HTMLElement;
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.classList.add("flash");
    setTimeout(() => card.classList.remove("flash"), 1200);
  }
});

$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  send(input.value);
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send(input.value);
  }
});
$("#reset").addEventListener("click", async () => {
  if (sessionId) await fetch(`/api/session/${sessionId}/reset`, { method: "POST" });
  sessionId = "";
  localStorage.removeItem("sw_session");
  chat.innerHTML = "";
  xray.innerHTML = "";
  sent.length = 0;
  skyTargets = [];
  skyFocus = null;
  drawSky();
  starMap?.reset();
  setTargetPill(null);
  setFocusStrip(null);
  renderSuggest();
});

// ---------- proposal export (Markdown, everything traceable) ----------
function proposalMarkdown(doc: Dict) {
  const ev = (doc.evidence || []) as Dict[];
  if (isEn) {
    const lines = [
      `# Observation Candidate Proposal ${doc.proposal_id}`,
      "",
      `- Target: **${doc.target}**`,
      `- Coordinates (ICRS J2000, from NASA Exoplanet Archive): RA ${Number(doc.ra).toFixed(4)}°, Dec ${Number(doc.dec).toFixed(4)}°`,
      `- Priority: ${prioLabel(doc.priority)}`,
      `- Saved at: ${doc["@timestamp"]}  Version: v${doc.version ?? 1}`,
      "",
      "## Rationale",
      "",
      ...String(doc.rationale || "").split(/\n+/).filter(Boolean).map((l: string) => `- ${l}`),
      "",
      "## Evidence",
      "",
      ...ev.flatMap((e) => [
        `### ${e.evidence_id} · ${e.tool} (${e.total} hits)`,
        "",
        `- Query range: ${e.searched}`,
        `- Sources: ${(e.sources || []).join("; ")}`,
        ...((e.records || []) as Dict[]).slice(0, 5).map((r) => `- Record: ${Object.entries(r).map(([k, v]) => `${k}=${v}`).join(", ")}`),
        "",
      ]),
      `> ${disclaimerText(doc.disclaimer)}`,
      "",
      `_Generated by StarWarp; the original record can be looked up by proposal ID ${doc.proposal_id} in the system (logs-starwarp.proposals-default)._`,
    ];
    return lines.join("\n");
  }
  const lines = [
    `# 观测候选提案 ${doc.proposal_id}`,
    "",
    `- 目标：**${doc.target}**`,
    `- 坐标（ICRS J2000，取自 NASA Exoplanet Archive）：RA ${Number(doc.ra).toFixed(4)}°，Dec ${Number(doc.dec).toFixed(4)}°`,
    `- 优先级：${prioLabel(doc.priority)}`,
    `- 保存时间：${doc["@timestamp"]}　版本：v${doc.version ?? 1}`,
    "",
    "## 观测理由",
    "",
    ...String(doc.rationale || "").split(/\n+/).filter(Boolean).map((l: string) => `- ${l}`),
    "",
    "## 证据",
    "",
    ...ev.flatMap((e) => [
      `### ${e.evidence_id} · ${e.tool}（命中 ${e.total}）`,
      "",
      `- 查询范围：${e.searched}`,
      `- 来源：${(e.sources || []).join("；")}`,
      ...((e.records || []) as Dict[]).slice(0, 5).map((r) => `- 记录：${Object.entries(r).map(([k, v]) => `${k}=${v}`).join("，")}`),
      "",
    ]),
    `> ${doc.disclaimer || "保存提案不代表已安排望远镜观测。"}`,
    "",
    `_由 StarWarp 星跃生成；可在系统中按提案 ID ${doc.proposal_id} 回查原始记录（logs-starwarp.proposals-default）。_`,
  ];
  return lines.join("\n");
}
function downloadProposal(doc: Dict) {
  const blob = new Blob([proposalMarkdown(doc)], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${doc.proposal_id || "proposal"}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---------- context organisation & session audit (技术应用：上下文组织、写入与检索) ----------
function renderContext(d: Dict) {
  const sub = L(`第 ${d.turn} 轮 · 除系统提示（${d.system_prompt_chars} 字）外，模型收到的全部内容`, `Turn ${d.turn} · everything the model received except the system prompt (${d.system_prompt_chars} chars)`);
  const history = L(`最近 ${d.history_turns} 轮（上限 ${d.history_limit} 轮，只含问答文本；工具结果以证据编号和摘要进入会话状态）`, `Last ${d.history_turns} turns (limit ${d.history_limit}; Q&A text only — tool results enter session state as evidence IDs and summaries)`);
  return el(`<details class="card ctx" open><summary><b>${L("本轮上下文", "Context for this turn")}</b> <span class="muted">${esc(sub)}</span></summary>
    <div class="searched"><span class="muted">${L("会话状态", "Session state")}</span></div><pre>${esc(d.state)}</pre>
    <div class="searched"><span class="muted">${L("对话历史", "Conversation history")}</span> ${esc(history)}</div>
    <div class="searched"><span class="muted">${L("可用工具", "Available tools")}</span> ${d.tools.map((t: string) => `<code>${esc(t)}</code>`).join(" ")}</div></details>`);
}

$("#audit-btn").addEventListener("click", async () => {
  if (!sessionId) return;
  const r = await fetch(`/api/session/${sessionId}/audit`);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    xray.prepend(el(`<div class="card error"><div class="err">${esc(d.detail || L("审计查询失败", "Audit query failed"))}</div></div>`));
    return;
  }
  const rows = (d.rows as Dict[]).map((x) => `<tr><td>${esc(String(x["@timestamp"]).slice(11, 19))}</td><td>${esc(x.turn)}</td><td><code>${esc(x.tool)}</code></td><td>${esc(x.total)}</td><td>${esc(x.took_ms)} ms</td><td>${esc(x.status)}</td></tr>`).join("");
  const sub = d.static
    ? L(`离线回放：从本次会话整理 ${d.rows.length} 条调用记录`, `Offline replay: ${d.rows.length} call records assembled for this session`)
    : L(`从 logs-starwarp.trace-default 读回 ${d.rows.length} 条调用记录 · ${d.took_ms} ms`, `Read ${d.rows.length} call records from logs-starwarp.trace-default · ${d.took_ms} ms`);
  const cols = isEn ? ["Time (UTC)", "Turn", "Tool / write", "Hits", "Took", "Status"] : ["时间 (UTC)", "轮", "工具 / 写入", "命中", "耗时", "状态"];
  xray.prepend(el(`<div class="card audit"><div class="chead"><b>${L("会话审计", "Session Audit")}</b> <span class="muted">${esc(sub)}</span></div>
    <table class="tbl"><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>
    <details><summary>${d.static ? L("对应的 ES|QL（离线站点未执行）", "Equivalent ES|QL (not executed on the static site)") : L("实际执行的 ES|QL", "ES|QL actually executed")}</summary><pre>${esc(d.esql)}\n-- params: ${esc(JSON.stringify(d.params))}</pre></details></div>`));
});

// ---------- focus strip under the visuals ----------
function setFocusStrip(a: Dict | null, solar = false) {
  const box = $("#focus-strip");
  if (solar) {
    box.innerHTML = isEn
      ? `<b>Solar System</b><span>Heliocentric ecliptic coordinates · Astropy built-in ephemeris</span>`
      : `<b>太阳系</b><span>日心黄道坐标 · Astropy 内置星历</span>`;
  } else if (a) {
    box.innerHTML = `<b>${esc(a.target)}</b><span>RA ${fmt(a.ra, 4)}° · Dec ${fmt(a.dec, 4)}°${a.dist_ly != null ? ` · ${fmt(a.dist_ly)} ${L("光年", "light-years")}` : ""}</span>
      <a href="https://exoplanetarchive.ipac.caltech.edu/overview/${encodeURIComponent(a.target)}" target="_blank">NASA</a>`;
  } else {
    box.innerHTML = `<span class="muted">${L("选择或提到一颗候选行星，三个视图会同时定位到它", "Select or mention a candidate planet and all three views will locate it")}</span>`;
  }
}
setFocusStrip(null);

// ---------- proposal look-up by ID ----------
$("#lookup-toggle").addEventListener("click", () => {
  const f = $("#lookup") as HTMLFormElement;
  f.hidden = !f.hidden;
  if (!f.hidden) ($("#lookup-id") as HTMLInputElement).focus();
});
$("#lookup").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = ($("#lookup-id") as HTMLInputElement).value.trim();
  if (!id) return;
  chat.querySelector(".intro")?.remove();
  const r = await fetch(`/api/proposals/${encodeURIComponent(id)}`);
  const d = await r.json().catch(() => ({}));
  chat.append(
    r.ok
      ? el(`<div class="msg bot"><div class="result"><div class="rhead">${L("按 ID 回查", "Look-up by ID")} <code>${esc(id)}</code> · logs-starwarp.proposals-default · ${L("命中 1 条", "1 hit")}${d.mode === "replay" ? ` <span class="tag replay">${L("回放", "Replay")}</span>` : ""}</div>
          <div class="kv"><span>${L("目标", "Target")}</span><b>${esc(d.target)}</b></div><div class="kv"><span>${L("优先级", "Priority")}</span>${esc(prioLabel(d.priority))}</div>
          <div class="kv"><span>${L("理由", "Rationale")}</span><div>${md(d.rationale || "")}</div></div><div class="disclaimer">${esc(d.disclaimer || "")}</div>
          <button class="ghost mini export">${L("导出 Markdown", "Export Markdown")}</button>
          <details><summary>${L("完整文档", "Full document")}</summary><pre>${esc(JSON.stringify(d, null, 2))}</pre></details></div></div>`)
      : el(`<div class="msg bot"><div class="err">${L(`回查 ${esc(id)}：${esc(d.detail || "未找到")}`, `Look-up ${esc(id)}: ${esc(d.detail || "not found")}`)}</div></div>`),
  );
  if (r.ok) chat.lastElementChild?.querySelector(".export")?.addEventListener("click", () => downloadProposal(d));
  scrollChat();
});
// Hidden shortcut: Ctrl+Shift+R toggles live/replay without restarting (设计 9).
document.addEventListener("keydown", async (e) => {
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "r") {
    e.preventDefault();
    const r = await fetch("/api/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: mode === "replay" ? "live" : "replay" }),
    }).then((r) => r.json());
    setModePill(r.mode);
    $("#reset").click();
  }
});

async function health() {
  const p = $("#health-pill");
  try {
    const h = await fetch("/api/health").then((r) => r.json());
    setModePill(h.mode);
    const ok = h.es.ok && h.model_configured;
    p.textContent = h.static
      ? L("离线回放：内置录制", "Offline replay: bundled recording")
      : h.mode === "replay" ? L("回放：不调用模型与 ES", "Replay: model and ES not called") : ok ? `ES ${h.es.version} · ${h.model}` : !h.es.ok ? L("ES 不可用", "ES unavailable") : L("模型未配置", "Model not configured");
    p.className = `pill ${h.static || h.mode === "replay" || ok ? "muted" : "bad"}`;
  } catch {
    p.textContent = L("后端不可用", "Backend unavailable");
    p.className = "pill bad";
    if (!chat.children.length) setModePill(mode);
  }
}

drawSky();
initVisuals();
health();
setInterval(health, 15000);
