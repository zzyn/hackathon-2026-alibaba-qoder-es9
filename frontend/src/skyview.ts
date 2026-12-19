/**
 * Sky image (需求 10.2): a DSS2 colour cutout centred on the current target (served and cached by
 * the backend via CDS hips2fits, so it also works in offline replay), with an SVG overlay of the
 * search cone and the ZTF alert objects returned by search_alerts.
 *
 * The cutout is a gnomonic (TAN) projection, north up and east left; markers are placed with the
 * same projection (see `tanProject`).
 */
import { L } from "./i18n";
import { STATIC } from "./staticApi";

export type AlertObj = { object_id: string; ra: number; dec: number; event_type?: string | null };

export interface SkyView {
  goto(name: string, ra: number, dec: number): void;
  showAlerts(center: { ra: number; dec: number }, radiusArcmin: number, objects: AlertObj[]): void;
}

const W = 640;
const H = 360;
const FOCUS_FOV = 0.3; // degrees across the long side
const TYPE_COLOR: Record<string, string> = {
  VS: "#ff6b6b",
  SN: "#ff9f43",
  AGN: "#c38fff",
  asteroid: "#5fd38d",
  bogus: "#8b97b3",
};
const D2R = Math.PI / 180;

/** Gnomonic projection of (ra, dec) about (ra0, dec0), in degrees on the tangent plane (xi east, eta north). */
export function tanProject(ra: number, dec: number, ra0: number, dec0: number): [number, number] {
  const d = dec * D2R, d0 = dec0 * D2R, da = (ra - ra0) * D2R;
  const cosc = Math.sin(d0) * Math.sin(d) + Math.cos(d0) * Math.cos(d) * Math.cos(da);
  const xi = (Math.cos(d) * Math.sin(da)) / cosc;
  const eta = (Math.cos(d0) * Math.sin(d) - Math.sin(d0) * Math.cos(d) * Math.cos(da)) / cosc;
  return [xi / D2R, eta / D2R];
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function createSkyView(container: HTMLElement, caption: (t: string) => void): SkyView {
  container.innerHTML = `
    <div class="sv">
      <img class="sv-img" alt="${L("天区影像", "Sky image")}" />
      <svg class="sv-ovl" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet"></svg>
      <div class="sv-msg"></div>
    </div>`;
  const img = container.querySelector(".sv-img") as HTMLImageElement;
  const svg = container.querySelector(".sv-ovl") as SVGSVGElement;
  const msg = container.querySelector(".sv-msg") as HTMLElement;
  let seq = 0;
  // The <img> stays hidden until an image has actually loaded: before the first target, or after a
  // failed load, the browser would otherwise draw a broken-image icon with the alt text.
  img.hidden = true;
  msg.textContent = L("设定当前目标后，这里显示它周边的 DSS2 天区影像", "Set a current target to see its DSS2 sky image here");

  function load(ra: number, dec: number, fov: number, then: () => void) {
    const my = ++seq;
    msg.textContent = L("加载天区影像…", "Loading sky image…");
    svg.innerHTML = "";
    img.onload = () => {
      if (my !== seq) return;
      img.hidden = false;
      msg.textContent = "";
      then();
    };
    img.onerror = () => {
      if (my !== seq) return;
      img.hidden = true;
      msg.textContent = L("天区影像加载失败（网络不可用，且没有该天区的缓存）", "Failed to load the sky image (network unavailable and no cached image for this field)");
      then();
    };
    img.src = STATIC
      ? `/static-api/sky/dss2_${ra.toFixed(4)}_${dec.toFixed(4)}_${fov.toFixed(3)}_${W}x${H}.jpg`
      : `/api/skyimage?ra=${ra.toFixed(4)}&dec=${dec.toFixed(4)}&fov=${fov.toFixed(3)}&w=${W}&h=${H}`;
  }

  function reticle(fov: number) {
    const scale = fov / W; // deg per pixel
    const arcmin = Math.max(1, Math.round((fov * 60) / 3));
    const barPx = arcmin / 60 / scale;
    const c = { x: W / 2, y: H / 2 };
    return `
      <g class="sv-ret"><line x1="${c.x - 14}" y1="${c.y}" x2="${c.x - 5}" y2="${c.y}"/><line x1="${c.x + 5}" y1="${c.y}" x2="${c.x + 14}" y2="${c.y}"/>
      <line x1="${c.x}" y1="${c.y - 14}" x2="${c.x}" y2="${c.y - 5}"/><line x1="${c.x}" y1="${c.y + 5}" x2="${c.x}" y2="${c.y + 14}"/></g>
      <g class="sv-scale"><line x1="16" y1="${H - 16}" x2="${16 + barPx}" y2="${H - 16}"/><text x="16" y="${H - 22}">${arcmin}′</text></g>
      <g class="sv-compass" transform="translate(${W - 30},${H - 36})"><line x1="0" y1="0" x2="0" y2="-20"/><text x="-4" y="-24">N</text><line x1="0" y1="0" x2="-20" y2="0"/><text x="-32" y="4">E</text></g>`;
  }

  return {
    goto(name, ra, dec) {
      load(ra, dec, FOCUS_FOV, () => {
        svg.innerHTML = reticle(FOCUS_FOV);
      });
      caption(L(`${name} · RA ${ra.toFixed(4)}° Dec ${dec.toFixed(4)}° · DSS2 彩色 · 视场 ${Math.round(FOCUS_FOV * 60)}′`, `${name} · RA ${ra.toFixed(4)}° Dec ${dec.toFixed(4)}° · DSS2 colour · field ${Math.round(FOCUS_FOV * 60)}′`));
    },
    showAlerts(center, radiusArcmin, objects) {
      const fov = Math.max(0.15, (radiusArcmin / 60) * 2.6);
      const scale = fov / W;
      const px = (ra: number, dec: number): [number, number] => {
        const [xi, eta] = tanProject(ra, dec, center.ra, center.dec);
        return [W / 2 - xi / scale, H / 2 - eta / scale]; // east is left, north is up
      };
      load(center.ra, center.dec, fov, () => {
        const counts = new Map<string, number>();
        let s = reticle(fov) + `<circle class="sv-cone" cx="${W / 2}" cy="${H / 2}" r="${(radiusArcmin / 60 / scale).toFixed(1)}"/>`;
        for (const o of objects) {
          const t = o.event_type || L("未分类", "Unclassified");
          counts.set(t, (counts.get(t) || 0) + 1);
          const [x, y] = px(o.ra, o.dec);
          s += `<circle class="sv-obj" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" stroke="${TYPE_COLOR[t] || "#7cc4ff"}"><title>${esc(o.object_id)} · ${esc(t)}</title></circle>`;
        }
        svg.innerHTML = s;
        const legend = [...counts.entries()].map(([t, n]) => `${t} ${n}`).join(" · ");
        caption(L(`告警锥形 ${radiusArcmin}′ · ${objects.length} 个天体${legend ? ` · ${legend}` : ""}`, `Alert cone ${radiusArcmin}′ · ${objects.length} objects${legend ? ` · ${legend}` : ""}`));
      });
    },
  };
}
