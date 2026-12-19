/**
 * Observability charts for check_visibility: tonight's altitude curve (day / twilight / astronomical night shaded,
 * threshold line, observable windows labelled) and observable hours per month for the next 12 months.
 * One series each → no legend; values via direct labels and hover titles.
 */
import { L, isEn } from "./i18n";

type Dict = Record<string, any>;
const esc = (s: any) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const W = 600;
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SITE_EN: Record<string, string> = {
  国家天文台兴隆观测站: "Xinglong Station, NAOC",
  云南天文台丽江高美古观测站: "Lijiang Gaomeigu Station, YNAO",
  上海天文台佘山观测站: "Sheshan Station, SHAO",
};

function altitudeChart(a: Dict) {
  const H = 190, M = { l: 38, r: 10, t: 12, b: 22 };
  const pw = W - M.l - M.r, ph = H - M.t - M.b;
  const pts: Dict[] = a.curve;
  const n = pts.length;
  const lo = -20, hi = 90;
  const x = (i: number) => M.l + (i / (n - 1)) * pw;
  const y = (v: number) => M.t + (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * ph;
  let s = `<svg class="lc-svg" viewBox="0 0 ${W} ${H}">`;
  // sky background by Sun altitude
  for (let i = 0; i < n - 1; i++) {
    const sun = pts[i].sun;
    const fill = sun > 0 ? "#1b2a46" : sun > -18 ? "#121a30" : "#070b16";
    s += `<rect x="${x(i)}" y="${M.t}" width="${x(i + 1) - x(i) + 0.5}" height="${ph}" fill="${fill}"/>`;
  }
  for (const v of [0, 30, 60, 90]) {
    s += `<line class="lc-grid" x1="${M.l}" x2="${W - M.r}" y1="${y(v)}" y2="${y(v)}"/><text class="lc-tick" x="${M.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}°</text>`;
  }
  s += `<line class="lc-thr" x1="${M.l}" x2="${W - M.r}" y1="${y(a.min_alt)}" y2="${y(a.min_alt)}"/>
        <text class="lc-tick" x="${W - M.r - 2}" y="${y(a.min_alt) - 4}" text-anchor="end">${L(`最低高度 ${a.min_alt}°`, `Min altitude ${a.min_alt}°`)}</text>`;
  // observable windows
  const idx = (t: string) => pts.findIndex((p) => p.t === t);
  for (const w of a.windows) {
    let i0 = idx(w.start), i1 = idx(w.end);
    if (i0 < 0) i0 = pts.findIndex((p) => p.t >= w.start);
    if (i1 < 0) i1 = i0;
    s += `<rect x="${x(i0)}" y="${M.t}" width="${Math.max(3, x(i1) - x(i0))}" height="${ph}" fill="#c08a25" opacity="0.28"/>
          <text class="lc-lab" x="${(x(i0) + x(i1)) / 2}" y="${M.t + 14}" text-anchor="middle">${esc(w.start)}–${esc(w.end)} · ${w.hours} h</text>`;
  }
  // target altitude
  s += `<path class="lc-line" stroke="#3d9be0" d="${pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.alt).toFixed(1)}`).join("")}"/>`;
  for (const [i, t] of [[0, "12:00"], [Math.round((n - 1) / 4), "18:00"], [Math.round((n - 1) / 2), "00:00"], [Math.round((3 * (n - 1)) / 4), "06:00"], [n - 1, "12:00"]] as [number, string][]) {
    s += `<text class="lc-tick" x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${t}</text>`;
  }
  for (let i = 0; i < n; i++) { // hover targets
    s += `<rect x="${x(i) - pw / n / 2}" y="${M.t}" width="${pw / n}" height="${ph}" fill="transparent"><title>${L(`${esc(pts[i].t)} 目标高度 ${pts[i].alt}° · 太阳 ${pts[i].sun}°`, `${esc(pts[i].t)} target altitude ${pts[i].alt}° · Sun ${pts[i].sun}°`)}</title></rect>`;
  }
  return s + "</svg>";
}

function monthlyChart(a: Dict) {
  const H = 130, M = { l: 10, r: 10, t: 18, b: 20 };
  const pw = W - M.l - M.r, ph = H - M.t - M.b;
  const ms: Dict[] = a.monthly;
  const max = Math.max(1, ...ms.map((m) => m.hours));
  const bw = pw / ms.length;
  const best = ms.reduce((b, m) => (m.hours > b.hours ? m : b), ms[0]);
  let s = `<svg class="lc-svg" viewBox="0 0 ${W} ${H}">`;
  ms.forEach((m, i) => {
    const h = (m.hours / max) * ph;
    const x = M.l + i * bw + bw * 0.18;
    const top = M.t + ph - h;
    if (m.hours > 0) s += `<path d="M${x},${M.t + ph} V${top + 4} Q${x},${top} ${x + 4},${top} H${x + bw * 0.64 - 4} Q${x + bw * 0.64},${top} ${x + bw * 0.64},${top + 4} V${M.t + ph} Z" fill="${m === best && best.hours > 0 ? "#c08a25" : "#3d9be0"}"><title>${L(`${esc(m.month)}：每晚约 ${m.hours} 小时`, `${esc(m.month)}: about ${m.hours} h per night`)}</title></path>`;
    const mon = +m.month.slice(5);
    s += `<text class="lc-tick" x="${x + bw * 0.32}" y="${top - 4}" text-anchor="middle">${m.hours}</text>
          <text class="lc-tick" x="${x + bw * 0.32}" y="${H - 6}" text-anchor="middle">${isEn ? MONTHS_EN[mon - 1] || m.month : `${mon}月`}</text>`;
  });
  s += `<line class="lc-grid" x1="${M.l}" x2="${W - M.r}" y1="${M.t + ph}" y2="${M.t + ph}"/>`;
  return s + "</svg>";
}

export function renderVisibility(a: Dict): HTMLElement {
  const box = document.createElement("div");
  box.className = "result lc";
  const n = a.night;
  const best = (a.monthly as Dict[]).reduce((b, m) => (m.hours > b.hours ? m : b), a.monthly[0]);
  const site = isEn ? SITE_EN[a.site] || a.site : a.site;
  const rhead = L(`可观测性 · ${esc(a.target)} · ${esc(site)} · ${esc(a.date)} 当晚（北京时间）· 天文夜 ${esc(n.start ?? "—")}–${esc(n.end ?? "—")}（${n.hours} h）`, `Observability · ${esc(a.target)} · ${esc(site)} · night of ${esc(a.date)} (Beijing time) · astronomical night ${esc(n.start ?? "—")}–${esc(n.end ?? "—")} (${n.hours} h)`);
  const bestText = best.hours > 0
    ? L(`最佳：${esc(best.month)}，每晚约 ${best.hours} h（金色）`, `Best: ${esc(best.month)}, about ${best.hours} h per night (gold)`)
    : L("全年均不可观测", "Not observable at any time of year");
  box.innerHTML = `<div class="rhead">${rhead}</div>
    <div class="lc-title"><b>${L("当晚目标高度角", "Target altitude tonight")}</b> <span class="muted">${L(`背景由浅到深：白天、晨昏、天文夜；色带为高于 ${a.min_alt}° 的可观测窗口`, `Background shade: day, twilight, astronomical night; band marks observable windows above ${a.min_alt}°`)}</span></div>
    ${altitudeChart(a)}
    <div class="lc-title" style="margin-top:8px"><b>${L("未来 12 个月每晚可观测时长（小时）", "Observable hours per night over the next 12 months")}</b> <span class="muted">${bestText}</span></div>
    ${monthlyChart(a)}`;
  return box;
}
