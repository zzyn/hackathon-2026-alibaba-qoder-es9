/**
 * 3D star map (需求 10.1–10.4). Positions come from real RA/Dec/distance:
 *   x = d·cosδ·cosα, y = d·cosδ·sinα, z = d·sinδ  (equatorial, light-years)
 * mapped to three.js as (x, z, −y) so that celestial north is "up".
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { L } from "./i18n";

export type Body = { pl_name?: string; target?: string; hostname?: string; ra: number; dec: number; dist_ly?: number | null };
type Host = [string, number, number, number, number, number | null]; // hostname, ra, dec, dist_ly, n_planets, st_teff

export interface StarMap {
  setHosts(hosts: Host[]): void;
  highlight(targets: Body[], dimmed: string[], radiusLy?: number | null): void;
  focus(t: Body): void;
  reset(): void;
  resize(): void;
}

const D2R = Math.PI / 180;
export function eqToVec(ra: number, dec: number, d: number) {
  const x = d * Math.cos(dec * D2R) * Math.cos(ra * D2R);
  const y = d * Math.cos(dec * D2R) * Math.sin(ra * D2R);
  const z = d * Math.sin(dec * D2R);
  return new THREE.Vector3(x, z, -y);
}

/** Approximate colour of a blackbody at temperature T (K), as linear-ish RGB in 0..1 (Tanner Helland fit). */
export function teffColor(t: number): [number, number, number] {
  const k = Math.min(400, Math.max(10, t / 100));
  const r = k <= 66 ? 255 : 329.7 * Math.pow(k - 60, -0.1332);
  const g = k <= 66 ? 99.47 * Math.log(k) - 161.12 : 288.12 * Math.pow(k - 60, -0.0755);
  const b = k >= 66 ? 255 : k <= 19 ? 0 : 138.52 * Math.log(k - 10) - 305.04;
  const c = (v: number) => Math.min(255, Math.max(0, v)) / 255;
  return [c(r), c(g), c(b)];
}

export function webglAvailable(): boolean {
  try {
    const c = document.createElement("canvas");
    return !!(window.WebGLRenderingContext && (c.getContext("webgl2") || c.getContext("webgl")));
  } catch {
    return false;
  }
}

function dotTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.35, "rgba(255,255,255,0.85)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function label(text: string, cls: string) {
  const el = document.createElement("div");
  el.className = `sm-label ${cls}`;
  el.textContent = text;
  return new CSS2DObject(el);
}

export function createStarMap(container: HTMLElement, onPick: (name: string) => void): StarMap | null {
  if (!webglAvailable()) return null;
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  container.append(renderer.domElement);
  const labels = new CSS2DRenderer();
  labels.domElement.className = "sm-labels";
  container.append(labels.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x03050b);
  const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 100000); // 55 = BASE_FOV
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.9, 0.55, 0.12);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  camera.position.set(90, 70, 140);
  const controls = new OrbitControls(camera, labels.domElement);
  controls.enableDamping = true;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.35;
  controls.minDistance = 2;
  controls.maxDistance = 3000;
  const tex = dotTexture();

  // Sun + distance rings (equatorial plane) for scale
  const sun = new THREE.Points(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]),
    new THREE.PointsMaterial({ size: 14, sizeAttenuation: false, map: tex, color: 0xffd479, transparent: true, depthWrite: false }),
  );
  scene.add(sun);
  const sunLabel = label(L("太阳", "Sun"), "sun");
  scene.add(sunLabel);
  for (const r of [10, 50, 100]) {
    const pts = Array.from({ length: 129 }, (_, i) => {
      const a = (i / 128) * Math.PI * 2;
      return new THREE.Vector3(r * Math.cos(a), 0, r * Math.sin(a));
    });
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x26314d, transparent: true, opacity: 0.8 })));
    const l = label(L(`${r} 光年`, `${r} light-years`), "ring");
    l.position.set(r, 0, 0);
    scene.add(l);
  }

  // Background: every known exoplanet host
  let hostsObj: THREE.Points | null = null;
  // Candidates (active) and previously shown but now excluded (dimmed)
  const known = new Map<string, Body>();
  let activeNames: string[] = [];
  const mkCand = (color: number, size: number, opacity: number) =>
    new THREE.Points(
      new THREE.BufferGeometry(),
      new THREE.PointsMaterial({ size, sizeAttenuation: false, map: tex, color, transparent: true, opacity, depthWrite: false }),
    );
  const active = mkCand(0x7cc4ff, 11, 1);
  const dim = mkCand(0x8b97b3, 7, 0.28);
  scene.add(dim, active);
  let candLabels: { obj: CSS2DObject; names: string[] }[] = [];
  let focusName = "";
  const syncLabels = () => {
    for (const l of candLabels) l.obj.visible = !l.names.includes(focusName);
  };

  // Focus marker
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(1, 1.25, 48),
    new THREE.MeshBasicMaterial({ color: 0xffd479, side: THREE.DoubleSide, transparent: true, opacity: 0.9 }),
  );
  ring.visible = false;
  scene.add(ring);
  const focusLabel = label("", "focus");
  focusLabel.visible = false;
  scene.add(focusLabel);
  let focusPos: THREE.Vector3 | null = null;
  const sightLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ color: 0xffd479, dashSize: 1.5, gapSize: 1, transparent: true, opacity: 0.5 }));
  scene.add(sightLine);

  function setPoints(obj: THREE.Points, names: string[]) {
    const pts = names.map((n) => known.get(n)).filter((b): b is Body => !!b && b.dist_ly != null).map((b) => eqToVec(b.ra, b.dec, b.dist_ly!));
    obj.geometry.dispose();
    obj.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    obj.userData.names = names.filter((n) => known.get(n)?.dist_ly != null);
  }

  // Warp effect (任务 4.7, P2): streaks in camera space during a jump to a new target.
  // Skipped entirely when the user prefers reduced motion.
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const BASE_FOV = 55;
  const FLIGHT_MS = 3000; // camera flight and warp share one duration; slow enough to follow on stage
  const N_WARP = 320;
  const warpBase = Array.from({ length: N_WARP }, () => {
    const a = Math.random() * Math.PI * 2;
    const r = 0.8 + Math.random() * 11;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, z: -1 - Math.random() * 80 };
  });
  const warpPos = new Float32Array(N_WARP * 6);
  const warpGeo = new THREE.BufferGeometry();
  warpGeo.setAttribute("position", new THREE.BufferAttribute(warpPos, 3));
  const warpCol = new Float32Array(N_WARP * 6);
  for (let i = 0; i < N_WARP; i++) {
    const hue = Math.random() < 0.25 ? [1.0, 0.85, 0.6] : [0.7, 0.88, 1.0]; // mostly blue-white, some warm
    warpCol.set([...hue, 0.02, 0.03, 0.08], i * 6);
  }
  warpGeo.setAttribute("color", new THREE.BufferAttribute(warpCol, 3));
  const warpMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  const warp = new THREE.LineSegments(warpGeo, warpMat);
  warp.frustumCulled = false;
  warp.visible = false;
  camera.add(warp);
  scene.add(camera);
  let warpT0 = -1;
  let lastFrame = performance.now();
  function updateWarp(now: number) {
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    if (warpT0 < 0) return;
    const p = (now - warpT0) / FLIGHT_MS;
    if (p >= 1) {
      warpT0 = -1;
      warp.visible = false;
      camera.fov = BASE_FOV;
      camera.updateProjectionMatrix();
      return;
    }
    const w = Math.pow(Math.sin(Math.PI * p), 1.2); // fade in → peak → fade out
    warp.visible = true;
    warpMat.opacity = 0.55 * w;
    const len = 0.4 + 22 * w;
    for (let i = 0; i < N_WARP; i++) {
      const b = warpBase[i];
      b.z += 90 * w * dt;
      if (b.z > -1) b.z -= 80;
      warpPos.set([b.x, b.y, b.z, b.x, b.y, b.z - len], i * 6);
    }
    warpGeo.attributes.position.needsUpdate = true;
    camera.fov = BASE_FOV + 18 * w;
    camera.updateProjectionMatrix();
  }

  // Arrival shockwave: an expanding ring at the target when a jump lands
  const shock = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 96),
    new THREE.MeshBasicMaterial({ color: 0xffd479, side: THREE.DoubleSide, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
  shock.visible = false;
  scene.add(shock);
  let shockT0 = -1;
  let shockPending = false;

  // Search-radius sweep: a sphere grows from the Sun to dist_ly_max; candidates light up as it passes them
  const sweepSphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24),
    new THREE.MeshBasicMaterial({ color: 0x3d9be0, transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
  const sweepRing = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(
    Array.from({ length: 160 }, (_, i) => new THREE.Vector3(Math.cos((i / 160) * Math.PI * 2), 0, Math.sin((i / 160) * Math.PI * 2)))),
    new THREE.LineBasicMaterial({ color: 0x7cc4ff, transparent: true, opacity: 0.9 }));
  sweepSphere.visible = sweepRing.visible = false;
  scene.add(sweepSphere, sweepRing);
  const SWEEP_MS = 2400;
  let sweep: { t0: number; radius: number } | null = null;
  let revealR = Infinity; // candidates beyond this distance are not lit yet
  let shownCount = -1;
  const sweepLabel = label("", "ring");
  sweepLabel.visible = false;
  scene.add(sweepLabel);

  // Camera tween
  let tween: { t0: number; dur: number; fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTgt: THREE.Vector3; toTgt: THREE.Vector3 } | null = null;
  function flyTo(target: THREE.Vector3, distance: number, jump = false) {
    if (jump && !reducedMotion) {
      warpT0 = performance.now();
      shockPending = true;
    }
    const dir = target.clone().normalize();
    if (dir.lengthSq() === 0) dir.set(0.5, 0.4, 0.8).normalize();
    const side = new THREE.Vector3(0, 1, 0).cross(dir).normalize().multiplyScalar(0.6);
    const toPos = target.clone().add(dir.multiplyScalar(distance * 0.55)).add(side.multiplyScalar(distance)).add(new THREE.Vector3(0, distance * 0.35, 0));
    tween = { t0: performance.now(), dur: FLIGHT_MS, fromPos: camera.position.clone(), toPos, fromTgt: controls.target.clone(), toTgt: target.clone() };
    controls.autoRotate = false;
  }

  // Picking
  const ray = new THREE.Raycaster();
  ray.params.Points = { threshold: 1.2 };
  const mouse = new THREE.Vector2();
  let downAt = 0;
  labels.domElement.addEventListener("pointerdown", () => {
    downAt = performance.now();
    controls.autoRotate = false;
  });
  labels.domElement.addEventListener("pointerup", (e) => {
    if (performance.now() - downAt > 250) return; // a drag, not a click
    const r = labels.domElement.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    ray.params.Points!.threshold = Math.max(0.4, camera.position.distanceTo(controls.target) / 60);
    for (const obj of [active, dim]) {
      const hit = ray.intersectObject(obj)[0];
      if (hit && hit.index != null) {
        onPick(obj.userData.names[hit.index]);
        return;
      }
    }
  });

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h);
    composer.setSize(w, h);
    composer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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
    updateWarp(performance.now());
    if (tween) {
      const t = Math.min(1, (performance.now() - tween.t0) / tween.dur);
      const k = ease(t);
      camera.position.lerpVectors(tween.fromPos, tween.toPos, k);
      controls.target.lerpVectors(tween.fromTgt, tween.toTgt, k);
      if (t === 1) {
        tween = null;
        if (shockPending && focusPos) {
          shockPending = false;
          shockT0 = performance.now();
        }
      }
    }
    const now = performance.now();
    if (shockT0 >= 0 && focusPos) {
      const p = (now - shockT0) / 1100;
      if (p >= 1) {
        shockT0 = -1;
        shock.visible = false;
      } else {
        shock.visible = true;
        shock.position.copy(focusPos);
        shock.lookAt(camera.position);
        shock.scale.setScalar(camera.position.distanceTo(focusPos) * (0.04 + 0.5 * p));
        (shock.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - p) * (1 - p);
      }
    }
    if (sweep) {
      const p = Math.min(1, (now - sweep.t0) / SWEEP_MS);
      const r = sweep.radius * (1 - Math.pow(1 - p, 3));
      revealR = r;
      sweepSphere.visible = sweepRing.visible = sweepLabel.visible = true;
      sweepSphere.scale.setScalar(Math.max(0.01, r));
      sweepRing.scale.setScalar(Math.max(0.01, r));
      (sweepSphere.material as THREE.MeshBasicMaterial).opacity = 0.022 * (p < 0.85 ? 1 : (1 - p) / 0.15 + 0.3);
      sweepLabel.position.set(r, 0, 0);
      (sweepLabel.element as HTMLElement).textContent = L(`检索半径 ${r.toFixed(0)} 光年`, `Search radius ${r.toFixed(0)} ly`);
      if (p === 1) {
        sweep = null;
        sweepSphere.visible = false;
        (sweepRing.material as THREE.LineBasicMaterial).opacity = 0.35; // keep the final radius as a faint ring
      }
    }
    const lit = activeNames.filter((n) => (known.get(n)?.dist_ly ?? Infinity) <= revealR);
    if (lit.length !== shownCount) {
      shownCount = lit.length;
      setPoints(active, lit);
      for (const l of candLabels) l.obj.visible = !l.names.includes(focusName) && l.names.some((n) => lit.includes(n));
    }
    (active.material as THREE.PointsMaterial).size = 11 + 2.5 * Math.sin(now / 380);
    if (focusPos) {
      ring.position.copy(focusPos);
      ring.lookAt(camera.position);
      const s = camera.position.distanceTo(focusPos) * 0.035 * (1 + 0.08 * Math.sin(performance.now() / 300));
      ring.scale.setScalar(s);
    }
    controls.update();
    composer.render();
    labels.render(scene, camera);
  });

  return {
    setHosts(hosts) {
      const pos: number[] = [];
      const col: number[] = [];
      for (const [, ra, dec, d, , teff] of hosts) {
        const v = eqToVec(ra, dec, d);
        pos.push(v.x, v.y, v.z);
        const b = 0.3 + 0.7 / (1 + d / 400); // nearer systems a little brighter
        const [r, g, bl] = teff ? teffColor(teff) : [0.8, 0.82, 0.88]; // colour of the host star's temperature
        col.push(r * b, g * b, bl * b);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
      hostsObj = new THREE.Points(g, new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, map: tex, vertexColors: true, transparent: true, depthWrite: false }));
      scene.add(hostsObj);
    },
    highlight(targets, dimmed, radiusLy) {
      for (const t of targets) if (t.pl_name) known.set(t.pl_name, t);
      activeNames = targets.map((t) => t.pl_name!).filter(Boolean);
      // dimmed = everything shown before and not in the current result (需求 10.3: weaken, don't vanish)
      const dimNames = [...new Set([...dimmed, ...[...known.keys()].filter((n) => !activeNames.includes(n))])];
      setPoints(active, activeNames);
      setPoints(dim, dimNames);
      for (const l of candLabels) scene.remove(l.obj);
      // planets of one system share a position: one label per position ("TRAPPIST-1 e, f")
      const groups = new Map<string, string[]>();
      for (const n of activeNames) {
        const b = known.get(n)!;
        if (b.dist_ly == null) continue;
        const key = `${b.ra.toFixed(3)},${b.dec.toFixed(3)}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(n);
      }
      candLabels = [...groups.values()].slice(0, 12).map((names) => {
        const b = known.get(names[0])!;
        const host = names[0].replace(/\s+\S+$/, "");
        const text = names.length > 1 && names.every((n) => n.startsWith(host + " "))
          ? `${host} ${names.map((n) => n.slice(host.length + 1)).join(", ")}`
          : names.join(", ");
        const obj = label(text, "cand");
        obj.position.copy(eqToVec(b.ra, b.dec, b.dist_ly!));
        scene.add(obj);
        return { obj, names };
      });
      syncLabels();
      const far = Math.max(20, ...activeNames.map((n) => known.get(n)?.dist_ly || 0));
      const radius = radiusLy || far * 1.05;
      shownCount = -1;
      (sweepRing.material as THREE.LineBasicMaterial).opacity = 0.9;
      if (reducedMotion) {
        revealR = Infinity;
        sweepRing.scale.setScalar(radius);
        sweepRing.visible = true;
      } else {
        revealR = 0;
        sweep = { t0: performance.now(), radius };
      }
      if (!focusPos) flyTo(new THREE.Vector3(), Math.max(far, radius * 0.75) * 1.4);
    },
    focus(t) {
      const name = t.target || t.pl_name || "";
      if (t.dist_ly == null) return;
      known.set(name, { ...t, pl_name: name });
      focusName = name;
      syncLabels();
      focusPos = eqToVec(t.ra, t.dec, t.dist_ly);
      ring.visible = true;
      focusLabel.visible = true;
      (focusLabel.element as HTMLElement).textContent = L(`${name} · ${t.dist_ly.toFixed(1)} 光年`, `${name} · ${t.dist_ly.toFixed(1)} ly`);
      focusLabel.position.copy(focusPos);
      sightLine.geometry.dispose();
      sightLine.geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), focusPos]);
      sightLine.computeLineDistances();
      // a "jump" only when the destination is far from where the camera is looking now
      const jump = controls.target.distanceTo(focusPos) > 3;
      flyTo(focusPos, Math.max(8, t.dist_ly * 0.45), jump);
    },
    reset() {
      known.clear();
      activeNames = [];
      setPoints(active, []);
      setPoints(dim, []);
      for (const l of candLabels) scene.remove(l.obj);
      candLabels = [];
      focusName = "";
      focusPos = null;
      ring.visible = false;
      focusLabel.visible = false;
      sightLine.geometry.dispose();
      sightLine.geometry = new THREE.BufferGeometry();
      flyTo(new THREE.Vector3(), 170);
      sweep = null;
      revealR = Infinity;
      sweepSphere.visible = sweepRing.visible = sweepLabel.visible = false;
      controls.autoRotate = true;
    },
    resize,
  };
}
