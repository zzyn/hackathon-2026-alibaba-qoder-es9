/**
 * Earth view ("地球视角的观测星图"): the sky as seen from Earth, from inside the celestial sphere.
 * - Background: Mellinger all-sky colour mosaic (CDS hips2fits, CAR, centred on RA 180°, RA increasing to the left),
 *   so texture u = (360° − RA) / 360°.
 * - Overlays: RA/Dec grid, every known exoplanet host (coloured by stellar temperature), the current candidates,
 *   the focused target, and the local horizon of an observatory at the current time (below-horizon sky darkened).
 * - Altitudes are geometric (no refraction), from GMST; good to a fraction of a degree, enough for planning.
 */
import * as THREE from "three";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { teffColor, type Body } from "./starmap";
import { L, isEn } from "./i18n";
import { STATIC } from "./staticApi";

type Host = [string, number, number, number, number, number | null];
export type Site = { name: string; en: string; lat: number; lon: number };
export const SITES: Site[] = [
  { name: "兴隆观测站（河北）", en: "Xinglong Station (Hebei)", lat: 40.3933, lon: 117.575 },
  { name: "丽江高美古（云南）", en: "Lijiang Gaomeigu (Yunnan)", lat: 26.6951, lon: 100.0302 },
  { name: "佘山（上海）", en: "Sheshan (Shanghai)", lat: 31.0961, lon: 121.1867 },
];

export interface EarthView {
  setHosts(hosts: Host[]): void;
  highlight(targets: Body[]): void;
  focus(t: Body & { target?: string }): void;
  resize(): void;
}

const D2R = Math.PI / 180;
const R = 1000;
const dir = (ra: number, dec: number) =>
  new THREE.Vector3(Math.cos(dec * D2R) * Math.cos(ra * D2R), Math.sin(dec * D2R), -Math.cos(dec * D2R) * Math.sin(ra * D2R));

export function lstDeg(date: Date, lonEast: number) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const gmst = 280.46061837 + 360.98564736629 * (jd - 2451545.0);
  return (((gmst + lonEast) % 360) + 360) % 360;
}
/** Altitude and azimuth (deg, azimuth from north through east) of (ra, dec) for a site at a time. */
export function altAz(ra: number, dec: number, site: Site, date: Date) {
  const ha = (lstDeg(date, site.lon) - ra) * D2R;
  const d = dec * D2R, lat = site.lat * D2R;
  const alt = Math.asin(Math.sin(d) * Math.sin(lat) + Math.cos(d) * Math.cos(lat) * Math.cos(ha));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(d) * Math.cos(lat)) + Math.PI;
  return { alt: alt / D2R, az: ((az / D2R) % 360 + 360) % 360 };
}

/** Low-precision solar RA/Dec (deg), good to ~0.01° — enough to tell day from night. */
export function sunRaDec(date: Date) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
  const L = 280.46 + 0.9856474 * n, g = (357.528 + 0.9856003 * n) * D2R;
  const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R;
  const eps = (23.439 - 0.0000004 * n) * D2R;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)) / D2R;
  return { ra: (ra + 360) % 360, dec: Math.asin(Math.sin(eps) * Math.sin(lam)) / D2R };
}

function label(text: string, cls: string) {
  const el = document.createElement("div");
  el.className = `sm-label ${cls}`;
  el.textContent = text;
  return new CSS2DObject(el);
}

export function createEarthView(container: HTMLElement): EarthView | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  container.append(renderer.domElement);
  const labels = new CSS2DRenderer();
  labels.domElement.className = "sm-labels";
  container.append(labels.domElement);
  const panel = document.createElement("div");
  panel.className = "ev-panel";
  container.append(panel);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x03050b);
  const camera = new THREE.PerspectiveCamera(70, 1, 1, 5000);
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

  // --- sky texture on the inside of the sphere
  const skyMat = new THREE.MeshBasicMaterial({ color: 0x555555, side: THREE.BackSide });
  new THREE.TextureLoader().load(STATIC ? "/static-api/sky/allsky_mellinger_4096.jpg" : "/api/allsky?survey=mellinger&w=4096", (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.repeat.x = -1; // SphereGeometry u = 0.5 + RA/360 → image u = 1.5 − u = (360 − RA)/360
    t.offset.x = 1.5;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    skyMat.map = t;
    skyMat.color.set(0xffffff);
    skyMat.needsUpdate = true;
  });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(R, 96, 64), skyMat));

  // --- RA/Dec grid
  const gridMat = new THREE.LineBasicMaterial({ color: 0x7cc4ff, transparent: true, opacity: 0.16 });
  const eqMat = new THREE.LineBasicMaterial({ color: 0x7cc4ff, transparent: true, opacity: 0.45 });
  for (let dec = -60; dec <= 60; dec += 30) {
    const pts = Array.from({ length: 181 }, (_, i) => dir(i * 2, dec).multiplyScalar(R * 0.99));
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), dec === 0 ? eqMat : gridMat));
  }
  for (let ra = 0; ra < 360; ra += 30) {
    const pts = Array.from({ length: 91 }, (_, i) => dir(ra, -90 + i * 2).multiplyScalar(R * 0.99));
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), gridMat));
    const l = label(`${ra / 15}h`, "ring");
    l.position.copy(dir(ra, 0).multiplyScalar(R * 0.98));
    scene.add(l);
  }

  // --- constellations (d3-celestial, BSD-3) with the twelve zodiac constellations emphasised, and the ecliptic
  const constGroup = new THREE.Group();
  scene.add(constGroup);
  fetch("/data/constellations.json").then((r) => r.json()).then((d) => {
    const plain: THREE.Vector3[] = [], zod: THREE.Vector3[] = [];
    for (const c of d.constellations) {
      const bucket = c.zodiac ? zod : plain;
      for (const seg of c.lines as [number, number][][]) {
        for (let i = 0; i + 1 < seg.length; i++) {
          bucket.push(dir(seg[i][0], seg[i][1]).multiplyScalar(R * 0.985), dir(seg[i + 1][0], seg[i + 1][1]).multiplyScalar(R * 0.985));
        }
      }
      const l = label(isEn ? c.en || c.zh : c.zh, c.zodiac ? "zodiac" : "const");
      l.position.copy(dir(c.center[0], c.center[1]).multiplyScalar(R * 0.98));
      constGroup.add(l);
    }
    constGroup.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(plain),
      new THREE.LineBasicMaterial({ color: 0x9fb3d9, transparent: true, opacity: 0.38 })));
    constGroup.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(zod),
      new THREE.LineBasicMaterial({ color: 0xffd479, transparent: true, opacity: 0.8 })));
  }).catch(() => {});
  const EPS = 23.4393 * D2R; // obliquity of the ecliptic (J2000)
  const ecl = Array.from({ length: 361 }, (_, i) => {
    const lam = i * D2R;
    const ra = Math.atan2(Math.sin(lam) * Math.cos(EPS), Math.cos(lam)) / D2R;
    const dec = Math.asin(Math.sin(EPS) * Math.sin(lam)) / D2R;
    return dir(ra, dec).multiplyScalar(R * 0.986);
  });
  const eclLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(ecl),
    new THREE.LineDashedMaterial({ color: 0xffb347, dashSize: 12, gapSize: 8, transparent: true, opacity: 0.75 }));
  eclLine.computeLineDistances();
  constGroup.add(eclLine);
  const eclLabel = label(L("黄道", "Ecliptic"), "zodiac");
  eclLabel.position.copy(ecl[100]);
  constGroup.add(eclLabel);

  // --- 二十八星宿: a boundary meridian at each determinative star (距星), coloured by the Four Symbols
  const XIANG: Record<string, number> = { 青龙: 0x4fd1a5, 玄武: 0x9d8cff, 白虎: 0xe6e8f2, 朱雀: 0xff6b5b };
  const XIANG_ZH: Record<string, string> = { 青龙: "东方", 玄武: "北方", 白虎: "西方", 朱雀: "南方" };
  const XIANG_EN: Record<string, string> = { 青龙: "Azure Dragon · East", 玄武: "Black Tortoise · North", 白虎: "White Tiger · West", 朱雀: "Vermilion Bird · South" };
  const XIU_EN: Record<string, string> = {
    角宿: "Horn", 亢宿: "Neck", 氐宿: "Root", 房宿: "Room", 心宿: "Heart", 尾宿: "Tail", 箕宿: "Basket",
    斗宿: "Dipper", 牛宿: "Ox", 女宿: "Girl", 虚宿: "Void", 危宿: "Rooftop", 室宿: "Encampment", 壁宿: "Wall",
    奎宿: "Legs", 娄宿: "Bond", 胃宿: "Stomach", 昴宿: "Hairy Head", 毕宿: "Net", 觜宿: "Turtle Beak", 参宿: "Three Stars",
    井宿: "Well", 鬼宿: "Ghost", 柳宿: "Willow", 星宿: "Star", 张宿: "Extended Net", 翼宿: "Wings", 轸宿: "Chariot",
  };
  const xiuGroup = new THREE.Group();
  scene.add(xiuGroup);
  fetch("/data/xiu28.json").then((r) => r.json()).then((d) => {
    const byXiang: Record<string, number[]> = {};
    for (const x of d.xiu as { xiu: string; xiang: string; ra: number; dec: number }[]) {
      const color = XIANG[x.xiang];
      const meridian = Array.from({ length: 46 }, (_, i) => dir(x.ra, -45 + i * 2).multiplyScalar(R * 0.984));
      xiuGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(meridian),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.32 })));
      const star = new THREE.Points(new THREE.BufferGeometry().setFromPoints([dir(x.ra, x.dec).multiplyScalar(R * 0.983)]),
        new THREE.PointsMaterial({ size: 9, sizeAttenuation: false, map: dotTex, color, transparent: true, depthWrite: false }));
      xiuGroup.add(star);
      const l = label(isEn ? XIU_EN[x.xiu] || x.xiu : x.xiu, "xiu");
      (l.element as HTMLElement).style.color = `#${color.toString(16).padStart(6, "0")}`;
      l.position.copy(dir(x.ra, x.dec + 3.5).multiplyScalar(R * 0.98));
      xiuGroup.add(l);
      (byXiang[x.xiang] ||= []).push(x.ra);
    }
    for (const [xiang, ras] of Object.entries(byXiang)) { // circular mean of the group's RAs
      const sx = ras.reduce((a, r) => a + Math.cos(r * D2R), 0), sy = ras.reduce((a, r) => a + Math.sin(r * D2R), 0);
      const l = label(isEn ? XIANG_EN[xiang] || xiang : `${XIANG_ZH[xiang]}${xiang}`, "xiang");
      (l.element as HTMLElement).style.color = `#${XIANG[xiang].toString(16).padStart(6, "0")}`;
      l.position.copy(dir(Math.atan2(sy, sx) / D2R, -38).multiplyScalar(R * 0.98));
      xiuGroup.add(l);
    }
  }).catch(() => {});

  // --- horizon of the selected site
  let site = SITES[0];
  let showConst = true, showHorizon = true, showXiu = true;
  const ground = new THREE.Mesh(
    new THREE.SphereGeometry(R * 0.97, 64, 32, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), // lower hemisphere (−y)
    new THREE.MeshBasicMaterial({ color: 0x120d08, transparent: true, opacity: 0.72, side: THREE.BackSide, depthWrite: false }),
  );
  const horizonLine = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(Array.from({ length: 180 }, (_, i) => new THREE.Vector3(Math.cos(i * 2 * D2R), 0, Math.sin(i * 2 * D2R)).multiplyScalar(R * 0.965))),
    new THREE.LineBasicMaterial({ color: 0xffb36b, transparent: true, opacity: 0.8 }),
  );
  scene.add(ground, horizonLine);
  const cardinals = (isEn ? ["N", "E", "S", "W"] : ["北", "东", "南", "西"]).map((t) => {
    const l = label(t, "horizon");
    scene.add(l);
    return l;
  });
  let zenith = new THREE.Vector3(0, 1, 0);
  function updateHorizon() {
    const lst = lstDeg(new Date(), site.lon);
    zenith = dir(lst, site.lat);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), zenith);
    ground.quaternion.copy(q);
    horizonLine.quaternion.copy(q);
    const pole = new THREE.Vector3(0, 1, 0);
    const north = pole.clone().sub(zenith.clone().multiplyScalar(pole.dot(zenith))).normalize();
    const east = dir(lst + 90, 0);
    [north, east, north.clone().negate(), east.clone().negate()].forEach((v, i) =>
      cardinals[i].position.copy(v.clone().multiplyScalar(R * 0.95)));
    camera.up.copy(zenith);
    if (!lookSet) { // first time: look due south, 45° up, so the opening view is sky rather than ground
      look = north.clone().negate().multiplyScalar(Math.SQRT1_2).add(zenith.clone().multiplyScalar(Math.SQRT1_2)).normalize();
      lookSet = true;
    }
    renderPanel();
  }

  // --- exoplanet hosts (faint, coloured by stellar temperature), candidates, focus
  const dotTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const g = c.getContext("2d")!;
    const grd = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grd.addColorStop(0, "rgba(255,255,255,1)");
    grd.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = grd;
    g.fillRect(0, 0, 32, 32);
    return new THREE.CanvasTexture(c);
  })();
  const cand = new THREE.Points(new THREE.BufferGeometry(),
    new THREE.PointsMaterial({ size: 10, sizeAttenuation: false, map: dotTex, color: 0x7cc4ff, transparent: true, depthWrite: false }));
  scene.add(cand);
  let candLabels: CSS2DObject[] = [];
  const focusRing = new THREE.Mesh(new THREE.RingGeometry(1, 1.18, 64),
    new THREE.MeshBasicMaterial({ color: 0xffd479, side: THREE.DoubleSide, transparent: true }));
  focusRing.visible = false;
  scene.add(focusRing);
  const focusLabel = label("", "focus");
  focusLabel.visible = false;
  scene.add(focusLabel);
  let focused: (Body & { target?: string }) | null = null;

  // --- looking around: drag to turn, wheel to zoom
  let look = dir(84, -5);
  let lookSet = false;
  let tween: { t0: number; from: THREE.Vector3; to: THREE.Vector3; fov0: number; fov1: number } | null = null;
  let drag: { x: number; y: number } | null = null;
  labels.domElement.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY }; tween = null; });
  window.addEventListener("pointerup", () => { drag = null; });
  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const k = (camera.fov / container.clientHeight) * D2R;
    const right = new THREE.Vector3().crossVectors(look, camera.up).normalize();
    look.applyAxisAngle(camera.up, (e.clientX - drag.x) * k);
    const pitched = look.clone().applyAxisAngle(right, (e.clientY - drag.y) * k);
    if (Math.abs(pitched.dot(camera.up)) < 0.995) look = pitched;
    look.normalize();
    drag = { x: e.clientX, y: e.clientY };
  });
  labels.domElement.addEventListener("wheel", (e) => {
    e.preventDefault();
    camera.fov = Math.min(100, Math.max(12, camera.fov * (e.deltaY > 0 ? 1.08 : 0.92)));
    camera.updateProjectionMatrix();
  }, { passive: false });

  // --- info panel: site picker + target visibility now
  function renderPanel() {
    let vis = L("选择一颗候选目标，查看它此刻在该观测站的高度角", "Select a candidate target to see its altitude at this observatory right now");
    if (focused) {
      const { alt, az } = altAz(focused.ra, focused.dec, site, new Date());
      const maxAlt = 90 - Math.abs(site.lat - focused.dec);
      const name = focused.target || focused.pl_name;
      vis = isEn
        ? `<b>${name}</b> altitude now <b class="${alt > 0 ? "up" : "down"}">${alt.toFixed(1)}°</b> (azimuth ${az.toFixed(0)}°, ${alt > 0 ? "above the horizon" : "below the horizon"}) · `
          + (maxAlt > 0 ? `peaks at ${maxAlt.toFixed(1)}° when crossing the meridian` : "never rises at this latitude")
        : `<b>${name}</b> 此刻高度角 <b class="${alt > 0 ? "up" : "down"}">${alt.toFixed(1)}°</b>（方位 ${az.toFixed(0)}°，${alt > 0 ? "在地平线以上" : "在地平线以下"}）· `
          + (maxAlt > 0 ? `过中天时最高 ${maxAlt.toFixed(1)}°` : "在该纬度永不升起");
    }
    const now = new Date();
    const sun = sunRaDec(now);
    const sAlt = altAz(sun.ra, sun.dec, site, now).alt;
    const sky = isEn
      ? sAlt > 0 ? `<b class="down">Daytime</b> (Sun at ${sAlt.toFixed(0)}°), not observable now`
        : sAlt > -18 ? `<b class="down">Twilight</b> (Sun at ${sAlt.toFixed(0)}°), the sky is not fully dark yet`
        : `<b class="up">Astronomical night</b> (Sun at ${sAlt.toFixed(0)}°)`
      : sAlt > 0 ? `<b class="down">白天</b>（太阳高度 ${sAlt.toFixed(0)}°），暂不可观测`
        : sAlt > -18 ? `<b class="down">晨昏</b>（太阳高度 ${sAlt.toFixed(0)}°），天空未完全暗下来`
        : `<b class="up">天文夜</b>（太阳高度 ${sAlt.toFixed(0)}°）`;
    const localTime = now.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
    panel.innerHTML = `<label class="ev-tg"><input type="checkbox" data-k="const" ${showConst ? "checked" : ""}/>${L("星座与黄道", "Constellations & ecliptic")}</label>
      <label class="ev-tg"><input type="checkbox" data-k="xiu" ${showXiu ? "checked" : ""}/>${L("二十八星宿", "28 Lunar Mansions")}</label>
      <label class="ev-tg"><input type="checkbox" data-k="hz" ${showHorizon ? "checked" : ""}/>${L("地平线", "Horizon")}</label>
      <select aria-label="${L("观测站", "Observatory")}">${SITES.map((s, i) => `<option value="${i}" ${s === site ? "selected" : ""}>${isEn ? s.en : s.name}</option>`).join("")}</select>
      <span class="muted">${localTime} ${L("北京时间", "Beijing time")}</span> · ${sky}<div>${vis}</div>`;
    panel.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((cb) => cb.addEventListener("change", () => {
      if (cb.dataset.k === "const") showConst = cb.checked;
      else if (cb.dataset.k === "xiu") showXiu = cb.checked;
      else showHorizon = cb.checked;
      xiuGroup.visible = showXiu;
      xiuGroup.traverse((o) => { if (o instanceof CSS2DObject) o.visible = showXiu; });
      constGroup.visible = showConst;
      constGroup.traverse((o) => { if (o instanceof CSS2DObject) o.visible = showConst; });
      ground.visible = horizonLine.visible = showHorizon;
      for (const c of cardinals) c.visible = showHorizon;
    }));
    panel.querySelector("select")!.addEventListener("change", (e) => {
      site = SITES[+(e.target as HTMLSelectElement).value];
      updateHorizon();
    });
  }
  updateHorizon();
  setInterval(updateHorizon, 30000); // the sky turns: keep horizon and altitude current

  function resize() {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    renderer.setSize(w, h);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(container);
  resize();

  const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const pane = container.closest(".pane");
  renderer.setAnimationLoop(() => {
    if (pane && !pane.classList.contains("on")) return; // only the visible view renders (saves the GPU during demos)
    if (tween) {
      const p = Math.min(1, (performance.now() - tween.t0) / 2200);
      const k = ease(p);
      look = tween.from.clone().lerp(tween.to, k).normalize();
      camera.fov = tween.fov0 + (tween.fov1 - tween.fov0) * k;
      camera.updateProjectionMatrix();
      if (p === 1) tween = null;
    }
    camera.position.set(0, 0, 0);
    camera.lookAt(look);
    if (focusRing.visible) {
      focusRing.lookAt(0, 0, 0);
      focusRing.scale.setScalar(R * 0.012 * (camera.fov / 40) * (1 + 0.08 * Math.sin(performance.now() / 300)));
    }
    renderer.render(scene, camera);
    labels.render(scene, camera);
  });

  return {
    setHosts(hosts) {
      const pos: number[] = [], col: number[] = [];
      for (const [, ra, dec, , , teff] of hosts) {
        const v = dir(ra, dec).multiplyScalar(R * 0.96);
        pos.push(v.x, v.y, v.z);
        const [r, g, b] = teff ? teffColor(teff) : [0.8, 0.82, 0.88];
        col.push(r, g, b);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      scene.add(new THREE.Points(geo, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, map: dotTex, vertexColors: true, transparent: true, opacity: 0.8, depthWrite: false })));
      // the dense patch in Cygnus–Lyra is NASA Kepler's field of view (thousands of transit discoveries)
      const kepler = label(L("开普勒视场（大量凌星行星）", "Kepler field (many transiting planets)"), "cand");
      kepler.position.copy(dir(290.67, 52).multiplyScalar(R * 0.95));
      scene.add(kepler);
    },
    highlight(targets) {
      cand.geometry.dispose();
      cand.geometry = new THREE.BufferGeometry().setFromPoints(targets.map((t) => dir(t.ra, t.dec).multiplyScalar(R * 0.95)));
      for (const l of candLabels) scene.remove(l);
      const seen = new Set<string>();
      candLabels = targets.filter((t) => {
        const key = `${t.ra.toFixed(2)},${t.dec.toFixed(2)}`;
        return seen.has(key) ? false : (seen.add(key), true);
      }).slice(0, 12).map((t) => {
        const l = label((t.pl_name || "").replace(/\s+\S+$/, ""), "cand");
        l.position.copy(dir(t.ra, t.dec).multiplyScalar(R * 0.94));
        scene.add(l);
        return l;
      });
    },
    focus(t) {
      focused = t;
      const v = dir(t.ra, t.dec);
      focusRing.position.copy(v.clone().multiplyScalar(R * 0.93));
      focusRing.visible = true;
      focusLabel.position.copy(v.clone().multiplyScalar(R * 0.92));
      (focusLabel.element as HTMLElement).textContent = t.target || t.pl_name || "";
      focusLabel.visible = true;
      renderPanel();
      if (reducedMotion) {
        look = v;
        camera.fov = 40;
        camera.updateProjectionMatrix();
      } else {
        tween = { t0: performance.now(), from: look.clone(), to: v, fov0: camera.fov, fov1: 40 };
      }
    },
    resize,
  };
}
