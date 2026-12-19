/**
 * Light curve chart (需求 11, 任务 6.3): one small-multiple panel per data segment (K2 campaign, ZTF band),
 * relative flux (median = 1) vs time, anomaly-candidate episodes shaded, ±threshold reference lines,
 * crosshair + tooltip, and an episode table as the accessible table view.
 * Palette validated for the dark surface (dataviz validate_palette.js: all checks pass).
 */
import { L, isEn } from "./i18n";

type Dict = Record<string, any>;

const C = { line: "#3d9be0", up: "#c08a25", down: "#a77be3" };
const W = 600;
const M = { l: 46, r: 12, t: 14, b: 22 };
const esc = (s: any) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const fmtT = (iso: string) => iso.slice(0, 16).replace("T", " ");

function quantile(sorted: number[], q: number) {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i];
}

function niceTicks(lo: number, hi: number, n = 3) {
  const step = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(step)));
  const s = [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= step) || step;
  const out: number[] = [];
  for (let v = Math.ceil(lo / s) * s; v <= hi + 1e-12; v += s) out.push(+v.toFixed(6));
  return out;
}

function panel(sector: Dict, pts: Dict[], eps: Dict[], thr: number): string {
  const dense = sector.mission === "K2";
  const H = dense ? 170 : 110;
  const ph = H - M.t - M.b;
  const pw = W - M.l - M.r;
  const ts = pts.map((p) => Date.parse(p.t));
  const fs = pts.map((p) => p.f);
  const t0 = Math.min(...ts), t1 = Math.max(...ts);
  const band = sector.mad && sector.median_flux ? (thr * sector.mad) / sector.median_flux : 0;
  // y-range: robust percentiles (+ the threshold band); points beyond it are drawn as edge arrows
  const sorted = [...fs].sort((a, b) => a - b);
  let lo = Math.min(quantile(sorted, 0.003), 1 - band * 1.4);
  let hi = Math.max(quantile(sorted, 0.997), 1 + band * 1.4);
  const pad = (hi - lo) * 0.06;
  lo -= pad;
  hi += pad;
  const x = (t: number) => M.l + ((t - t0) / Math.max(1, t1 - t0)) * pw;
  const y = (f: number) => M.t + (1 - (f - lo) / (hi - lo)) * ph;
  const clampY = (f: number) => Math.min(M.t + ph, Math.max(M.t, y(f)));

  let s = `<svg class="lc-svg" viewBox="0 0 ${W} ${H}" data-t0="${t0}" data-t1="${t1}" data-lo="${lo}" data-hi="${hi}" data-h="${H}">`;
  // grid + y axis
  for (const v of niceTicks(lo, hi)) {
    s += `<line class="lc-grid" x1="${M.l}" x2="${W - M.r}" y1="${y(v)}" y2="${y(v)}"/><text class="lc-tick" x="${M.l - 6}" y="${y(v) + 4}" text-anchor="end">${v.toFixed(v < 10 && hi - lo < 0.2 ? 3 : 2)}</text>`;
  }
  // x ticks: dates
  const spanDays = (t1 - t0) / 864e5;
  const nT = 5;
  for (let i = 0; i <= nT; i++) {
    const t = t0 + ((t1 - t0) * i) / nT;
    const d = new Date(t).toISOString();
    const lab = spanDays > 400 ? d.slice(0, 7) : d.slice(5, 10);
    const anchor = i === 0 ? "start" : i === nT ? "end" : "middle";
    s += `<text class="lc-tick" x="${x(t)}" y="${H - 6}" text-anchor="${anchor}">${lab}</text>`;
  }
  // threshold band
  if (band) {
    for (const v of [1 + band, 1 - band]) s += `<line class="lc-thr" x1="${M.l}" x2="${W - M.r}" y1="${y(v)}" y2="${y(v)}"/>`;
    s += `<text class="lc-tick" x="${W - M.r - 2}" y="${y(1 + band) - 4}" text-anchor="end">±${thr}×MAD</text>`;
  }
  // episodes (under the data)
  for (const e of eps) {
    const xa = x(Date.parse(e.start)), xb = x(Date.parse(e.end));
    const up = e.direction === "增亮";
    const col = up ? C.up : C.down;
    const title = isEn
      ? `${up ? "Brightening" : "Dimming"} candidate ${esc(fmtT(e.start))} · ${e.duration_h} h · peak ${e.peak_dev_mad}×MAD`
      : `${esc(e.direction)}候选 ${esc(fmtT(e.start))} · ${e.duration_h} h · 峰值 ${e.peak_dev_mad}×MAD`;
    s += `<rect class="lc-ep" x="${Math.min(xa, xb) - 2}" y="${M.t}" width="${Math.max(4, Math.abs(xb - xa) + 4)}" height="${ph}" fill="${col}"><title>${title}</title></rect>`;
  }
  // data
  if (dense) {
    let d = "";
    let prev = -Infinity;
    pts.forEach((p, i) => {
      const t = ts[i];
      d += `${t - prev > 6 * 36e5 ? "M" : "L"}${x(t).toFixed(1)},${clampY(p.f).toFixed(1)}`;
      prev = t;
    });
    s += `<path class="lc-line" d="${d}" stroke="${C.line}"/>`;
  } else {
    pts.forEach((p, i) => (s += `<circle class="lc-dot" cx="${x(ts[i]).toFixed(1)}" cy="${clampY(p.f).toFixed(1)}" r="4" fill="${C.line}"/>`));
  }
  // off-scale points: a small arrow on the edge they leave through (data is never silently dropped)
  pts.forEach((p, i) => {
    const off = L(`${esc(fmtT(p.t))} 相对流量 ${p.f.toFixed(3)}（超出纵轴）`, `${esc(fmtT(p.t))} relative flux ${p.f.toFixed(3)} (off scale)`);
    if (p.f > hi) s += `<path class="lc-off" d="M${x(ts[i])},${M.t + 1} l-4,7 h8 z"><title>${off}</title></path>`;
    else if (p.f < lo) s += `<path class="lc-off" d="M${x(ts[i])},${M.t + ph - 1} l-4,-7 h8 z"><title>${off}</title></path>`;
  });
  // one direct label per panel: the most significant episode (the rest are in the table)
  const e = [...eps].sort((p, q) => Math.abs(q.peak_dev_mad) - Math.abs(p.peak_dev_mad))[0];
  if (e) {
    const tp = Date.parse(e.peak_time);
    const pk = pts[ts.indexOf(tp)];
    const up = e.direction === "增亮";
    const off = pk && (pk.f > hi || pk.f < lo);
    const xp = x(tp);
    const anchor = xp > W - 230 ? "end" : "start";
    const txt = isEn
      ? `${up ? "▲" : "▼"} most significant ${e.peak_dev_mad > 0 ? "+" : ""}${e.peak_dev_mad}×MAD · ${fmtT(e.peak_time).slice(5)}${off ? ` · peak ${pk.f.toFixed(2)} (off scale)` : ""}`
      : `${up ? "▲" : "▼"} 最显著 ${e.peak_dev_mad > 0 ? "+" : ""}${e.peak_dev_mad}×MAD · ${fmtT(e.peak_time).slice(5)}${off ? ` · 峰值 ${pk.f.toFixed(2)}（超出纵轴）` : ""}`;
    s += `<text class="lc-lab" x="${xp + (anchor === "end" ? -8 : 8)}" y="${up ? M.t + 20 : M.t + ph - 8}" text-anchor="${anchor}">${esc(txt)}</text>`;
  }
  // hover layer
  s += `<line class="lc-cross" x1="0" x2="0" y1="${M.t}" y2="${M.t + ph}" visibility="hidden"/><circle class="lc-hot" r="5" visibility="hidden"/>`;
  s += `<rect class="lc-hit" x="${M.l}" y="${M.t}" width="${pw}" height="${ph}" fill="transparent"/></svg>`;
  return s;
}

export function renderLightcurve(a: Dict): HTMLElement {
  const box = document.createElement("div");
  box.className = "result lc";
  const bySector = new Map<string, Dict[]>();
  for (const p of a.curve) {
    if (!bySector.has(p.s)) bySector.set(p.s, []);
    bySector.get(p.s)!.push(p);
  }
  const panels = a.sectors.filter((s: Dict) => bySector.has(s.sector));
  // K2 first (dense), then ZTF bands
  panels.sort((p: Dict, q: Dict) => (p.mission === "K2" ? -1 : 0) - (q.mission === "K2" ? -1 : 0) || p.sector.localeCompare(q.sector));
  let html = `<div class="rhead">${L(`光变分析 · ${esc(a.host)} · 只用高质量点 · 阈值 ${a.threshold_mad}×MAD · <b>统计异常候选</b>（不等同于耀斑或凌星）`, `Light curve analysis · ${esc(a.host)} · high-quality points only · threshold ${a.threshold_mad}×MAD · <b>statistical anomaly candidates</b> (not equivalent to flares or transits)`)}
    <span class="lc-legend"><i style="background:${C.up}"></i>${L("▲ 增亮候选", "▲ Brightening candidates")} <i style="background:${C.down}"></i>${L("▼ 变暗候选", "▼ Dimming candidates")}</span></div>`;
  for (const s of panels) {
    const eps = a.episodes.filter((e: Dict) => e.sector === s.sector);
    const note = s.sampling_note ? ` <span class="lc-note">${esc(s.sampling_note)}</span>` : "";
    const meta = L(
      `${esc(s.span[0].slice(0, 10))} ~ ${esc(s.span[1].slice(0, 10))} · 高质量点 ${s.n_quality0}（排除 ${s.excluded_low_quality}） · MAD ${s.mad_pct_of_median}% · 候选 ${s.episodes ?? 0}（▲${s.brightening ?? 0} ▼${s.dimming ?? 0}）`,
      `${esc(s.span[0].slice(0, 10))} – ${esc(s.span[1].slice(0, 10))} · high-quality points ${s.n_quality0} (excluded ${s.excluded_low_quality}) · MAD ${s.mad_pct_of_median}% · candidates ${s.episodes ?? 0} (▲${s.brightening ?? 0} ▼${s.dimming ?? 0})`,
    );
    html += `<div class="lc-panel" data-sector="${esc(s.sector)}">
      <div class="lc-title"><b>${esc(s.sector)}</b>${note} <span class="muted">${meta}</span></div>
      ${panel(s, bySector.get(s.sector)!, eps, a.threshold_mad)}
      <div class="lc-tip" hidden></div></div>`;
  }
  const rows = [...a.episodes]
    .sort((p: Dict, q: Dict) => Math.abs(q.peak_dev_mad) - Math.abs(p.peak_dev_mad))
    .slice(0, 10)
    .map((e: Dict) => `<tr><td>${e.direction === "增亮" ? L("▲ 增亮", "▲ Brightening") : L("▼ 变暗", "▼ Dimming")}</td><td>${esc(e.sector)}</td><td>${esc(fmtT(e.start))}</td><td>${e.duration_h} h</td><td>${e.n_points}</td><td>${e.peak_dev_mad > 0 ? "+" : ""}${e.peak_dev_mad}</td></tr>`)
    .join("");
  const cols = isEn ? ["Direction", "Sector", "Start (UTC)", "Duration", "Points", "Peak ×MAD"] : ["方向", "数据段", "开始 (UTC)", "时长", "点数", "峰值 ×MAD"];
  html += `<details class="lc-table"><summary>${L("候选时段表（按偏离程度，前 10）", "Candidate episodes (top 10 by deviation)")}</summary><table class="tbl"><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows || `<tr><td colspan="6" class="muted">${L("无候选", "No candidates")}</td></tr>`}</tbody></table></details>`;
  box.innerHTML = html;

  // crosshair + tooltip per panel
  box.querySelectorAll<HTMLElement>(".lc-panel").forEach((pn) => {
    const svg = pn.querySelector("svg") as SVGSVGElement;
    const tip = pn.querySelector(".lc-tip") as HTMLElement;
    const sec = a.sectors.find((s: Dict) => s.sector === pn.dataset.sector);
    const pts = bySector.get(pn.dataset.sector!)!;
    const ts = pts.map((p) => Date.parse(p.t));
    const t0 = +svg.dataset.t0!, t1 = +svg.dataset.t1!, lo = +svg.dataset.lo!, hi = +svg.dataset.hi!, H = +svg.dataset.h!;
    const ph = H - M.t - M.b, pw = W - M.l - M.r;
    const cross = svg.querySelector(".lc-cross") as SVGLineElement;
    const hot = svg.querySelector(".lc-hot") as SVGCircleElement;
    const hit = svg.querySelector(".lc-hit") as SVGRectElement;
    hit.addEventListener("mousemove", (ev) => {
      const r = svg.getBoundingClientRect();
      const vx = ((ev.clientX - r.left) / r.width) * W;
      const t = t0 + ((vx - M.l) / pw) * (t1 - t0);
      let i = 0, best = Infinity;
      for (let k = 0; k < ts.length; k++) {
        const d = Math.abs(ts[k] - t);
        if (d < best) (best = d), (i = k);
      }
      const p = pts[i];
      const px = M.l + ((ts[i] - t0) / Math.max(1, t1 - t0)) * pw;
      const py = Math.min(M.t + ph, Math.max(M.t, M.t + (1 - (p.f - lo) / (hi - lo)) * ph));
      cross.setAttribute("x1", `${px}`);
      cross.setAttribute("x2", `${px}`);
      cross.setAttribute("visibility", "visible");
      hot.setAttribute("cx", `${px}`);
      hot.setAttribute("cy", `${py}`);
      hot.setAttribute("visibility", "visible");
      const dev = sec?.mad ? ((p.f - 1) * sec.median_flux) / sec.mad : null;
      tip.hidden = false;
      tip.innerHTML = `${esc(fmtT(p.t))} UTC<br>${L("相对流量", "Relative flux")} <b>${p.f.toFixed(4)}</b>${dev !== null ? ` · ${L("偏离", "deviation")} ${dev > 0 ? "+" : ""}${dev.toFixed(1)}×MAD` : ""}`;
      const left = (px / W) * r.width;
      tip.style.left = `${Math.min(r.width - 170, Math.max(0, left + 10))}px`;
    });
    hit.addEventListener("mouseleave", () => {
      cross.setAttribute("visibility", "hidden");
      hot.setAttribute("visibility", "hidden");
      tip.hidden = true;
    });
  });
  return box;
}
