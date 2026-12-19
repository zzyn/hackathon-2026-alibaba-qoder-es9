/**
 * Solar system view. Planets start at their real heliocentric positions *now* (show_solar_system tool / GET /api/solar,
 * Astropy built-in ephemeris) and then move on circular orbits with their real sidereal periods, at a chosen speed.
 * Distances are compressed (r^0.45) and sizes exaggerated so the whole system fits on one screen — the caption says so.
 * Planet and Sun looks (textures, Earth day/night, Saturn ring, tilts and spins) come from planetLook.ts.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { L, isEn, PLANET_KEY_EN } from "./i18n";
import { LOOK, MAX_SPIN, createPlanet, createSun, textureLoader, type Planet } from "./planetLook";

type Body = { name: string; key: string; en: string; xyz_au: [number, number, number]; r_au: number };
export type SolarSnapshot = { epoch: string; bodies: Body[]; focus?: string | null };

export interface SolarView {
  show(s: SolarSnapshot): void;
  focus(name: string | null): void;
  resize(): void;
}

const SUN_R = 3.2;
const scale = (au: number) => 18 * Math.pow(au, 0.45);
const FLIGHT_MS = 3000;
const SPEEDS = [0, 1, 10, 100]; // simulated days per second

function label(text: string, cls: string) {
  const el = document.createElement("div");
  el.className = `sm-label ${cls}`;
  el.textContent = text;
  return new CSS2DObject(el);
}

export function createSolarView(container: HTMLElement, onPick: (name: string) => void): SolarView | null {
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
  bar.innerHTML = `${SPEEDS.map((v) => `<button data-v="${v}">${v === 0 ? L("暂停", "Pause") : L(`${v} 天/秒`, v === 1 ? "1 day/s" : `${v} days/s`)}</button>`).join("")}
    <button data-now>${L("回到此刻", "Back to now")}</button><span class="gv-time"></span>`;
  container.append(bar);
  const timeEl = bar.querySelector(".gv-time") as HTMLElement;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x02030a);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 5000);
  camera.position.set(0, 125, 70);
  const controls = new OrbitControls(camera, labels.domElement);
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.25;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.9, 0.6, 0.85)); // high threshold: only the over-bright Sun blooms
  composer.addPass(new OutputPass());

  const tex = textureLoader(renderer);

  // decorative far-away star backdrop (not data)
  const starPos: number[] = [];
  for (let i = 0; i < 2500; i++) {
    const v = new THREE.Vector3().randomDirection().multiplyScalar(900 + Math.random() * 300);
    starPos.push(v.x, v.y, v.z);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute("position", new THREE.Float32BufferAttribute(starPos, 3));
  scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0x8b97b3, size: 1.2, sizeAttenuation: false })));

  // the Sun: textured, over-bright so the bloom pass gives it a corona
  scene.add(new THREE.AmbientLight(0xffffff, 0.06));
  scene.add(new THREE.PointLight(0xfff2d6, 3.4, 0, 0));
  const sun = createSun(SUN_R, tex);
  sun.name = "太阳";
  scene.add(sun);
  const sunLabel = label(L("太阳", "Sun"), "sun");
  sunLabel.position.set(0, SUN_R + 1.6, 0);
  scene.add(sunLabel);

  type P = { b: Body; look: (typeof LOOK)[string]; orbit: THREE.Group; body: THREE.Mesh; planet: Planet; lam0: number; rr: number;
    label: CSS2DObject };
  const planets = new Map<string, P>();
  const group = new THREE.Group();
  scene.add(group);
  let simDays = 0;
  let speed = reducedMotion ? 0 : 1;
  let epoch = new Date();

  function build(s: SolarSnapshot) {
    group.clear();
    planets.clear();
    epoch = new Date(s.epoch);
    simDays = 0;
    for (const b of s.bodies) {
      const look = LOOK[b.key];
      const rr = scale(b.r_au);
      // orbit path (circular approximation at the current distance)
      const ring = Array.from({ length: 160 }, (_, i) => new THREE.Vector3(rr * Math.cos((i / 160) * Math.PI * 2), 0, rr * Math.sin((i / 160) * Math.PI * 2)));
      group.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring), new THREE.LineBasicMaterial({ color: 0x2a3758, transparent: true, opacity: 0.8 })));
      const planet = createPlanet(b.key, look.r, tex);
      const orbit = planet.root; // carries the planet around the Sun
      group.add(orbit);
      const body = planet.body;
      body.name = b.name;
      const pname = (b: Body) => (isEn ? PLANET_KEY_EN[b.key] || b.en || b.name : b.name);
      const l = label(`${pname(b)} ${b.r_au.toFixed(1)}`, "cand");
      l.element.title = L(`${b.name}：此刻距太阳 ${b.r_au} AU`, `${pname(b)}: ${b.r_au} AU from the Sun right now`);
      group.add(l);
      const [x, y] = b.xyz_au;
      planets.set(b.name, { b, look, orbit, body, planet, lam0: Math.atan2(y, x), rr, label: l });
    }
    placePlanets(0, 0);
  }

  function placePlanets(dtDays: number, dtSec: number) {
    for (const p of planets.values()) {
      const lam = p.lam0 + (2 * Math.PI * simDays) / p.look.P; // ecliptic longitude
      // ecliptic (x, y) → three.js (x, −z), ecliptic plane = XZ, north ecliptic pole = +Y
      p.orbit.position.set(p.rr * Math.cos(lam), 0, -p.rr * Math.sin(lam));
      p.label.position.copy(p.orbit.position).add(new THREE.Vector3(0, p.look.r + 1.3, 0));
      p.planet.advance(dtDays, dtSec);
    }
    sun.rotation.y += Math.min((2 * Math.PI * dtDays) / 25.4, MAX_SPIN * dtSec);
  }

  // speed controls
  function setSpeed(v: number) {
    speed = v;
    bar.querySelectorAll<HTMLElement>("[data-v]").forEach((b) => b.classList.toggle("on", +b.dataset.v! === v));
  }
  bar.querySelectorAll<HTMLElement>("[data-v]").forEach((b) => b.addEventListener("click", () => setSpeed(+b.dataset.v!)));
  bar.querySelector("[data-now]")!.addEventListener("click", () => { simDays = 0; placePlanets(0, 0); });
  setSpeed(speed);

  // camera flight + follow the focused planet as it moves
  let tween: { t0: number; fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTgt: THREE.Vector3; toTgt: THREE.Vector3 } | null = null;
  let following: P | null = null;
  function fly(toTgt: THREE.Vector3, toPos: THREE.Vector3) {
    if (reducedMotion) {
      camera.position.copy(toPos);
      controls.target.copy(toTgt);
      return;
    }
    tween = { t0: performance.now(), fromPos: camera.position.clone(), toPos, fromTgt: controls.target.clone(), toTgt };
  }
  function focus(name: string | null) {
    following = null;
    if (!name || name === "太阳") {
      controls.autoRotate = !name;
      fly(new THREE.Vector3(), name ? new THREE.Vector3(0, 6, 14) : new THREE.Vector3(0, 125, 70));
      return;
    }
    const p = planets.get(name);
    if (!p) return;
    controls.autoRotate = false;
    following = p;
    const at = p.orbit.position.clone();
    const sunward = at.clone().normalize().negate(); // look at the lit face, from the Sun's side
    const d = p.look.r * 5.5;
    const side = new THREE.Vector3(0, 1, 0).cross(sunward).normalize().multiplyScalar(d * 0.4);
    fly(at, at.clone().add(sunward.multiplyScalar(d)).add(side).add(new THREE.Vector3(0, d * 0.3, 0)));
  }

  // picking
  const ray = new THREE.Raycaster();
  const mouse = new THREE.Vector2();
  let downAt = 0;
  labels.domElement.addEventListener("pointerdown", () => { downAt = performance.now(); controls.autoRotate = false; });
  labels.domElement.addEventListener("pointerup", (e) => {
    if (performance.now() - downAt > 250) return;
    const r = labels.domElement.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObjects([sun, ...[...planets.values()].map((p) => p.body)])[0];
    if (hit) {
      focus(hit.object.name);
      const info = planets.get(hit.object.name);
      onPick(info ? (isEn ? PLANET_KEY_EN[info.b.key] || info.b.en || info.b.name : info.b.name) : L("太阳", "Sun"));
    }
  });

  function resize() {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    renderer.setSize(w, h);
    composer.setSize(w, h);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(container);
  resize();

  const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  let last = performance.now();
  const pane = container.closest(".pane");
  renderer.setAnimationLoop(() => {
    const now = performance.now();
    const dtSec = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (pane && !pane.classList.contains("on")) return; // only the visible view renders (saves the GPU during demos)
    const dtDays = speed * dtSec;
    const before = following?.orbit.position.clone();
    simDays += dtDays;
    placePlanets(dtDays, dtSec);
    if (tween) {
      const t = Math.min(1, (now - tween.t0) / FLIGHT_MS);
      if (following) tween.toTgt.copy(following.orbit.position); // the planet keeps moving during the flight
      camera.position.lerpVectors(tween.fromPos, tween.toPos, ease(t));
      controls.target.lerpVectors(tween.fromTgt, tween.toTgt, ease(t));
      if (t === 1) tween = null;
    } else if (following && before) { // ride along with the focused planet
      const delta = following.orbit.position.clone().sub(before);
      camera.position.add(delta);
      controls.target.add(delta);
    }
    const shown = new Date(epoch.getTime() + simDays * 86400000);
    timeEl.textContent = `${shown.toISOString().slice(0, 10)}${simDays >= 1 ? L(`（+${simDays.toFixed(0)} 天）`, ` (+${simDays.toFixed(0)} d)`) : L("（此刻）", " (now)")}`;
    controls.update();
    composer.render();
    labels.render(scene, camera);
  });

  return {
    show(s) {
      build(s);
      focus(s.focus ?? null);
    },
    focus,
    resize,
  };
}
