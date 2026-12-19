/**
 * Milky Way view, two modes:
 *  - "银河全景": a schematic galaxy (bulge, bar, four arms, Orion Spur; procedurally generated, not an observation)
 *    rotating clockwise as seen from the north Galactic pole; the Sun sits ~26,700 ly from the centre and every known
 *    exoplanet host is placed at its true galactic position around it. The Sun's path is traced as it orbits.
 *  - "跟随太阳": the camera rides with the Sun as it moves at ~229 km/s towards l = 90°, b = 0°, while the eight planets
 *    orbit it; their trails become helices. The ecliptic is inclined ~60° to the Galactic plane, so the helices are
 *    oblique. The Sun's forward distance is compressed (stated in the caption) or the helix would look like a line.
 *    Sun and planets share the solar view's textured looks (planetLook.ts), loaded the first time this mode opens.
 * Galactic frame (x → Galactic Centre, y → l = 90° (direction of rotation), z → north Galactic pole) maps to
 * three.js as (−x, z, y) in the galaxy scene, with the Galactic Centre at the origin.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { SolarSnapshot } from "./solar";
import { L, isEn, PLANET_KEY_EN } from "./i18n";
import { MAX_SPIN, createPlanet, createSun, textureLoader, type Planet } from "./planetLook";

type Host = [string, number, number, number, number, number | null];
export type GalaxyFacts = {
  sun_to_center_ly: number; sun_above_plane_ly: number; circular_speed_kms: number; orbital_period_myr: number;
  disk_diameter_ly: number; exoplanet_dist_ly_p50: number; exoplanet_dist_ly_p90: number; exoplanet_dist_ly_p99: number;
};
export interface GalaxyView {
  show(f: GalaxyFacts, solar?: SolarSnapshot): void;
  setHosts(hosts: Host[]): void;
  resize(): void;
}

const D2R = Math.PI / 180;
// ICRS (equatorial) unit vector → Galactic (x→GC, y→l=90°, z→NGP); standard J2000 rotation matrix
const T = [
  [-0.0548755604, -0.8734370902, -0.4838350155],
  [0.4941094279, -0.4448296300, 0.7469822445],
  [-0.8676661490, -0.1980763734, 0.4559837762],
];
function eqToGal(ra: number, dec: number): [number, number, number] {
  const e = [Math.cos(dec * D2R) * Math.cos(ra * D2R), Math.cos(dec * D2R) * Math.sin(ra * D2R), Math.sin(dec * D2R)];
  return [0, 1, 2].map((i) => T[i][0] * e[0] + T[i][1] * e[1] + T[i][2] * e[2]) as [number, number, number];
}
const EPS = 23.4393 * D2R;
// ecliptic basis (x → vernal equinox, y → λ = 90°) expressed in Galactic coordinates
const ECL_X = eqToGal(0, 0);
const ECL_Y = eqToGal(90, EPS / D2R);

const SCALE = 1 / 100; // galaxy scene unit = 100 ly
const PLANETS = [
  { key: "mercury", name: "水星", a: 0.387, P: 0.241, color: 0x9a9590, r: 0.35 },
  { key: "venus", name: "金星", a: 0.723, P: 0.615, color: 0xd9b878, r: 0.5 },
  { key: "earth", name: "地球", a: 1.0, P: 1.0, color: 0x4f8fe0, r: 0.55 },
  { key: "mars", name: "火星", a: 1.524, P: 1.881, color: 0xc1603a, r: 0.42 },
  { key: "jupiter", name: "木星", a: 5.203, P: 11.86, color: 0xc9a27a, r: 1.2 },
  { key: "saturn", name: "土星", a: 9.537, P: 29.46, color: 0xd8c08a, r: 1.05 },
  { key: "uranus", name: "天王星", a: 19.19, P: 84.01, color: 0x8fd3dc, r: 0.8 },
  { key: "neptune", name: "海王星", a: 30.07, P: 164.8, color: 0x4b6fd8, r: 0.8 },
];
const orbitR = (a: number) => 6 * Math.pow(a, 0.45);

function label(text: string, cls: string) {
  const el = document.createElement("div");
  el.className = `sm-label ${cls}`;
  el.textContent = text;
  return new CSS2DObject(el);
}
const gauss = () => {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};

export function createGalaxyView(container: HTMLElement, caption: (t: string) => void): GalaxyView | null {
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
  const bar = document.createElement("div");
  bar.className = "gv-bar";
  bar.innerHTML = `<button data-m="galaxy" class="on">${L("银河全景", "Galaxy Overview")}</button><button data-m="ride">${L("跟随太阳", "Follow the Sun")}</button><button data-play>${L("暂停", "Pause")}</button><span class="gv-time"></span>`;
  container.append(bar);
  const timeEl = bar.querySelector(".gv-time") as HTMLElement;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  let playing = !reducedMotion;
  (bar.querySelector("[data-play]") as HTMLElement).textContent = playing ? L("暂停", "Pause") : L("播放", "Play");

  const dot = (() => {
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

  // ======================= galaxy scene =======================
  let facts: GalaxyFacts = { sun_to_center_ly: 26700, sun_above_plane_ly: 68, circular_speed_kms: 229, orbital_period_myr: 219,
    disk_diameter_ly: 100000, exoplanet_dist_ly_p50: 0, exoplanet_dist_ly_p90: 0, exoplanet_dist_ly_p99: 0 };
  const R0 = () => facts.sun_to_center_ly * SCALE;
  const gScene = new THREE.Scene();
  gScene.background = new THREE.Color(0x02030a);
  const gCam = new THREE.PerspectiveCamera(50, 1, 0.5, 20000);
  gCam.position.set(0, 520, 420);
  const gCtl = new OrbitControls(gCam, labels.domElement);
  gCtl.enableDamping = true;
  const galaxy = new THREE.Group(); // rotates as a whole (schematic: rigid pattern)
  gScene.add(galaxy);

  (function buildGalaxy() {
    const pos: number[] = [], col: number[] = [];
    const push = (x: number, y: number, z: number, c: [number, number, number]) => { pos.push(x, y, z); col.push(...c); };
    const k = Math.tan(12 * D2R); // arm pitch angle ~12°
    // four trailing log-spiral arms; one passes ~33,200 ly at the Sun's azimuth (Perseus), the next ~23,800 (Sagittarius)
    for (let arm = 0; arm < 4; arm++) {
      const phi0 = arm * Math.PI / 2;
      for (let i = 0; i < 9000; i++) {
        const phi = phi0 + (Math.random() * 2.4 - 0.4) * Math.PI;
        const r = 33200 * Math.exp(-k * (phi - phi0));
        if (r < 3500 || r > 52000) continue;
        const w = 900 + r * 0.03;
        const rr = r + gauss() * w;
        const a = phi + gauss() * 0.02;
        const pink = Math.random() < 0.04;
        const c: [number, number, number] = pink ? [1, 0.45, 0.65] : [0.62 + Math.random() * 0.2, 0.72 + Math.random() * 0.15, 1];
        push(rr * Math.cos(a) * SCALE, gauss() * 250 * SCALE, rr * Math.sin(a) * SCALE, c);
      }
    }
    // Orion Spur through the Sun
    for (let i = 0; i < 2500; i++) {
      const t = Math.random() * 2 - 1;
      const r = 26700 + t * 2500 + gauss() * 500;
      const a = t * 0.18 + gauss() * 0.01;
      push(r * Math.cos(a) * SCALE, gauss() * 200 * SCALE, r * Math.sin(a) * SCALE, [0.75, 0.82, 1]);
    }
    // exponential disc
    for (let i = 0; i < 26000; i++) {
      const r = -11000 * Math.log(1 - Math.random() * 0.99);
      if (r > 55000) continue;
      const a = Math.random() * Math.PI * 2;
      const b = 0.3 + 0.3 * Math.random();
      push(r * Math.cos(a) * SCALE, gauss() * 350 * SCALE, r * Math.sin(a) * SCALE, [b, b * 0.95, b * 0.9]);
    }
    // bar (~27° from the Sun–centre line) and bulge
    for (let i = 0; i < 4000; i++) {
      const u = gauss() * 5000, v = gauss() * 1600;
      const ang = Math.PI + 27 * D2R;
      push((u * Math.cos(ang) - v * Math.sin(ang)) * SCALE, gauss() * 700 * SCALE, (u * Math.sin(ang) + v * Math.cos(ang)) * SCALE, [1, 0.82, 0.55]);
    }
    for (let i = 0; i < 4000; i++) {
      push(gauss() * 2600 * SCALE, gauss() * 1700 * SCALE, gauss() * 2600 * SCALE, [1, 0.86, 0.62]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    galaxy.add(new THREE.Points(geo, new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, map: dot, vertexColors: true,
      transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false })));
  })();
  const gcLabel = label(L("银心（人马座 A*）", "Galactic Center (Sagittarius A*)"), "ring");
  gScene.add(gcLabel);

  // the Sun (inside the rotating group, so it is carried around the centre)
  const sunGroup = new THREE.Group();
  galaxy.add(sunGroup);
  const sunPt = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]),
    new THREE.PointsMaterial({ size: 16, sizeAttenuation: false, map: dot, color: 0xffd479, transparent: true, depthWrite: false }));
  sunGroup.add(sunPt);
  const sunLabel = label(L("太阳", "Sun"), "focus");
  sunGroup.add(sunLabel);
  const hostsGroup = new THREE.Group();
  sunGroup.add(hostsGroup);
  const p90Ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(
    Array.from({ length: 96 }, (_, i) => new THREE.Vector3(Math.cos(i / 96 * Math.PI * 2), 0, Math.sin(i / 96 * Math.PI * 2)))),
    new THREE.LineBasicMaterial({ color: 0x7cc4ff, transparent: true, opacity: 0.7 }));
  sunGroup.add(p90Ring);
  const p90Label = label("", "cand");
  sunGroup.add(p90Label);
  const orbitRing = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ color: 0xffd479, dashSize: 6, gapSize: 6, transparent: true, opacity: 0.35 }));
  gScene.add(orbitRing);
  const TRAIL_N = 600;
  const trailPos = new Float32Array(TRAIL_N * 3);
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
  trailGeo.setDrawRange(0, 0);
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0xffd479, transparent: true, opacity: 0.9 }));
  gScene.add(trail);
  let trailN = 0;

  function placeSun() {
    sunGroup.position.set(R0(), facts.sun_above_plane_ly * SCALE, 0);
    sunLabel.position.set(0, 6, 0);
    orbitRing.geometry.dispose();
    orbitRing.geometry = new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 256 }, (_, i) => new THREE.Vector3(R0() * Math.cos(i / 256 * Math.PI * 2), 0, R0() * Math.sin(i / 256 * Math.PI * 2))));
    orbitRing.computeLineDistances();
    const r90 = facts.exoplanet_dist_ly_p90 * SCALE;
    p90Ring.scale.setScalar(Math.max(0.01, r90));
    p90Label.position.set(r90, 2, 0);
    (p90Label.element as HTMLElement).textContent = facts.exoplanet_dist_ly_p90
      ? L(`90% 已知系外行星系统在 ${facts.exoplanet_dist_ly_p90.toLocaleString()} 光年内`, `90% of known exoplanet systems lie within ${facts.exoplanet_dist_ly_p90.toLocaleString()} ly`) : "";
  }
  placeSun();

  // ======================= ride-along scene (helices) =======================
  const rScene = new THREE.Scene();
  rScene.background = new THREE.Color(0x02030a);
  const rCam = new THREE.PerspectiveCamera(55, 1, 0.1, 5000);
  const rCtl = new OrbitControls(rCam, labels.domElement);
  rCtl.enableDamping = true;
  rCtl.enabled = false;
  // local frame: x3 = Galactic y (direction of motion), y3 = Galactic z (NGP), z3 = Galactic x (towards the centre)
  const g2r = (g: [number, number, number]) => new THREE.Vector3(g[1], g[2], g[0]);
  const ex = g2r(ECL_X), ey = g2r(ECL_Y);
  const AU_PER_YR = 229 * 3.15576e7 / 1.496e8; // ≈ 48.3 AU per year
  const COMPRESS = 40; // forward distance compressed 40× so the helices are visible
  const FWD_PER_YR = (AU_PER_YR / COMPRESS) * 6; // in scene units (1 AU ≈ 6 units at Earth's orbit)
  // ecliptic frame for the planets' local axes: x → vernal equinox, y → north ecliptic pole, −z → λ = 90° (as in solar.ts)
  const eclBasis = new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().makeBasis(ex, ex.clone().cross(ey), ey.clone().negate()));
  const rSun = new THREE.Group(); // filled with the textured Sun on first entry (see ensureLooks)
  rSun.quaternion.copy(eclBasis); // spin axis ≈ ecliptic pole (the Sun's 7° tilt is ignored)
  rScene.add(rSun);
  rScene.add(new THREE.AmbientLight(0xffffff, 0.12)); // low enough that the terminator reads, high enough that small backlit planets stay visible
  const rLight = new THREE.PointLight(0xfff2d6, 3.4, 0, 0);
  rScene.add(rLight);
  const rSunLabel = label(L("太阳", "Sun"), "sun");
  rScene.add(rSunLabel);
  const rPlanets = PLANETS.map((p) => {
    const m = new THREE.Group(); // orbit carrier; the textured planet goes in on first entry (see ensureLooks)
    m.quaternion.copy(eclBasis);
    rScene.add(m);
    const N = 900;
    const buf = new Float32Array(N * 3), colBuf = new Float32Array(N * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(buf, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colBuf, 3));
    geo.setDrawRange(0, 0);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95 }));
    line.frustumCulled = false;
    rScene.add(line);
    const l = label(isEn ? PLANET_KEY_EN[p.key] || p.name : p.name, "cand");
    rScene.add(l);
    return { ...p, mesh: m, look: null as Planet | null, buf, colBuf, geo, n: 0, lambda0: 0, label: l };
  });
  let looksLoaded = false;
  function ensureLooks() { // textures (shared with the solar view, so usually cached) load only when this mode is opened
    if (looksLoaded) return;
    looksLoaded = true;
    const tex = textureLoader(renderer);
    rSun.add(createSun(2.2, tex));
    for (const p of rPlanets) {
      p.look = createPlanet(p.key, p.r, tex, [48, 32]);
      p.mesh.add(p.look.root);
    }
  }
  const motionArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 14, 0xffd479, 3, 1.6);
  rScene.add(motionArrow);
  const motionLabel = label(L("运动方向：l = 90°（天鹅座方向）", "Direction of motion: l = 90° (toward Cygnus)"), "zodiac");
  rScene.add(motionLabel);

  function setSolarPhases(s?: SolarSnapshot) {
    for (const p of rPlanets) {
      const b = s?.bodies.find((x) => x.key === p.key);
      p.lambda0 = b ? Math.atan2(b.xyz_au[1], b.xyz_au[0]) : Math.random() * Math.PI * 2; // ecliptic longitude now
      p.n = 0;
      p.geo.setDrawRange(0, 0);
    }
  }
  setSolarPhases();

  // ======================= time & modes =======================
  let mode: "galaxy" | "ride" = "galaxy";
  let tMyr = 0; // galaxy mode clock (million years)
  let tYr = 0; // ride mode clock (years)
  const MYR_PER_SEC = 219 / 40; // one Galactic orbit ≈ 40 s
  const YR_PER_SEC = 0.6;
  let last = performance.now();

  function setMode(m: "galaxy" | "ride") {
    mode = m;
    bar.querySelectorAll<HTMLElement>("[data-m]").forEach((b) => b.classList.toggle("on", b.dataset.m === m));
    gCtl.enabled = m === "galaxy";
    rCtl.enabled = m === "ride";
    const show = (o: CSS2DObject, on: boolean) => { o.visible = on; (o.element as HTMLElement).style.display = on ? "" : "none"; };
    for (const o of [gcLabel, sunLabel, p90Label]) show(o, m === "galaxy");
    for (const p of rPlanets) show(p.label, m === "ride");
    show(rSunLabel, m === "ride");
    show(motionLabel, m === "ride");
    // galaxy: soft glow on the star cloud; ride: high threshold so only the over-bright Sun blooms (as in solar.ts)
    bloom.strength = m === "ride" ? 0.7 : 0.45;
    bloom.radius = m === "ride" ? 0.6 : 0.4;
    bloom.threshold = m === "ride" ? 0.85 : 0.35;
    if (m === "ride") {
      ensureLooks();
      tYr = 0;
      setSolarPhases(lastSolar);
      rCam.position.set(-30, 26, 46);
      rCtl.target.set(0, 0, 0);
    }
    updateCaption();
  }
  bar.querySelectorAll<HTMLElement>("[data-m]").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.m as "galaxy" | "ride")));
  bar.querySelector("[data-play]")!.addEventListener("click", (e) => {
    playing = !playing;
    (e.target as HTMLElement).textContent = playing ? L("暂停", "Pause") : L("播放", "Play");
  });
  let lastSolar: SolarSnapshot | undefined;

  function updateCaption() {
    caption(mode === "galaxy"
      ? L(`银河系示意（旋臂为程序生成，非观测图）· 太阳距银心约 ${facts.sun_to_center_ly.toLocaleString()} 光年，绕银心一周约 ${facts.orbital_period_myr} 百万年 · 蓝点为已知系外行星系统的真实位置`,
        `Milky Way schematic (spiral arms procedurally generated, not an observation) · Sun about ${facts.sun_to_center_ly.toLocaleString()} light-years from the centre, one orbit takes about ${facts.orbital_period_myr} million years · blue dots are the true positions of known exoplanet systems`)
      : L(`跟随太阳：以约 ${facts.circular_speed_kms} km/s 朝 l = 90° 前进（为看清螺旋，前进距离压缩 ${COMPRESS} 倍；行星距离按 r^0.45 压缩）· 黄道面与银盘约成 60°`,
        `Following the Sun: moving at about ${facts.circular_speed_kms} km/s toward l = 90° (forward distance compressed ${COMPRESS}× so the helices are visible; planet distances compressed by r^0.45) · the ecliptic is tilted about 60° to the galactic plane`));
  }

  function resize() {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    renderer.setSize(w, h);
    composer.setSize(w, h);
    labels.setSize(w, h);
    for (const c of [gCam, rCam]) {
      c.aspect = w / h;
      c.updateProjectionMatrix();
    }
  }
  const composer = new EffectComposer(renderer);
  const gPass = new RenderPass(gScene, gCam);
  composer.addPass(gPass);
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.45, 0.4, 0.35);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  new ResizeObserver(resize).observe(container);
  resize();

  const pane = container.closest(".pane");
  renderer.setAnimationLoop(() => {
    if (pane && !pane.classList.contains("on")) return; // only the visible view renders (saves the GPU during demos)
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (mode === "galaxy") {
      if (playing) tMyr += dt * MYR_PER_SEC;
      galaxy.rotation.y = -2 * Math.PI * (tMyr / facts.orbital_period_myr); // clockwise seen from the north Galactic pole
      const sp = new THREE.Vector3();
      sunGroup.getWorldPosition(sp);
      sunLabel.position.set(0, 6, 0);
      if (playing && (trailN === 0 || sp.distanceTo(new THREE.Vector3(trailPos[(trailN - 1) * 3], trailPos[(trailN - 1) * 3 + 1], trailPos[(trailN - 1) * 3 + 2])) > 1)) {
        if (trailN < TRAIL_N) trailN++;
        else trailPos.copyWithin(0, 3);
        trailPos.set([sp.x, sp.y, sp.z], (trailN - 1) * 3);
        trailGeo.attributes.position.needsUpdate = true;
        trailGeo.setDrawRange(0, trailN);
      }
      timeEl.textContent = L(`已过去 ${tMyr.toFixed(0)} 百万年 · 第 ${Math.floor(tMyr / facts.orbital_period_myr) + 1} 圈`,
        `${tMyr.toFixed(0)} million years elapsed · orbit ${Math.floor(tMyr / facts.orbital_period_myr) + 1}`);
      gPass.scene = gScene;
      gPass.camera = gCam;
      gCtl.update();
    } else {
      if (playing) tYr += dt * YR_PER_SEC;
      const dtDays = playing ? dt * YR_PER_SEC * 365.25 : 0; // simulated days this frame (drives spins and the Moon)
      const sun = new THREE.Vector3(tYr * FWD_PER_YR, 0, 0);
      rSun.children[0]?.rotateY(Math.min((2 * Math.PI * dtDays) / 25.4, MAX_SPIN * dt));
      rSun.position.copy(sun);
      rLight.position.copy(sun);
      rSunLabel.position.copy(sun).add(new THREE.Vector3(0, 3.5, 0));
      motionArrow.position.copy(sun).add(new THREE.Vector3(0, -8, 0));
      motionLabel.position.copy(sun).add(new THREE.Vector3(10, -8, 0));
      for (const p of rPlanets) {
        const ang = p.lambda0 + (2 * Math.PI * tYr) / p.P;
        const R = orbitR(p.a);
        const pos = sun.clone().add(ex.clone().multiplyScalar(R * Math.cos(ang))).add(ey.clone().multiplyScalar(R * Math.sin(ang)));
        p.mesh.position.copy(pos);
        if (p.look) {
          p.look.setSunPos(sun); // Earth's day/night terminator follows the moving Sun
          p.look.advance(dtDays, dt);
        }
        p.label.position.copy(pos).add(new THREE.Vector3(0, p.r + 1, 0));
        if (playing) {
          const N = p.buf.length / 3;
          if (p.n < N) p.n++;
          else p.buf.copyWithin(0, 3);
          p.buf.set([pos.x, pos.y, pos.z], (p.n - 1) * 3);
          const c = new THREE.Color(p.color);
          for (let i = 0; i < p.n; i++) {
            const f = Math.pow(i / Math.max(1, p.n - 1), 1.6); // fade the old end of the trail
            p.colBuf.set([c.r * f, c.g * f, c.b * f], i * 3);
          }
          p.geo.attributes.position.needsUpdate = true;
          p.geo.attributes.color.needsUpdate = true;
          p.geo.setDrawRange(0, p.n);
        }
      }
      // camera rides along with the Sun
      const delta = sun.clone().sub(rCtl.target);
      rCam.position.add(delta);
      rCtl.target.copy(sun);
      timeEl.textContent = L(`已过去 ${tYr.toFixed(1)} 年 · 太阳在银河系中前进约 ${(tYr * AU_PER_YR).toFixed(0)} AU`,
        `${tYr.toFixed(1)} years elapsed · Sun has travelled about ${(tYr * AU_PER_YR).toFixed(0)} AU through the Milky Way`);
      gPass.scene = rScene;
      gPass.camera = rCam;
      rCtl.update();
    }
    composer.render();
    labels.render(mode === "galaxy" ? gScene : rScene, mode === "galaxy" ? gCam : rCam);
  });
  setMode("galaxy");

  return {
    show(f, solar) {
      facts = { ...facts, ...f };
      if (solar) lastSolar = solar;
      placeSun();
      trailN = 0;
      trailGeo.setDrawRange(0, 0);
      updateCaption();
    },
    setHosts(hosts) {
      const pos: number[] = [];
      for (const [, ra, dec, d] of hosts) {
        const g = eqToGal(ra, dec).map((v) => v * d * SCALE);
        pos.push(-g[0], g[2], g[1]); // galactic → galaxy scene (−x, z, y)
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      hostsGroup.add(new THREE.Points(geo, new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, map: dot, color: 0x7cc4ff,
        transparent: true, opacity: 0.85, depthWrite: false })));
    },
    resize,
  };
}
