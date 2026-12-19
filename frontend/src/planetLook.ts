/**
 * Shared planet and Sun looks for the solar-system view and the Milky Way "跟随太阳" (ride-along) mode.
 * Materials: Solar System Scope 2K textures (CC BY 4.0); Earth has a day/night shader (city lights on the night side),
 * a cloud layer, an atmosphere rim and the Moon; Saturn has its ring texture; axial tilts and spin directions are real.
 *
 * A planet is built in a local frame whose XZ plane is the ecliptic and +Y the north ecliptic pole; the caller places
 * (and, if its scene uses another frame, orients) `root`.
 */
import * as THREE from "three";

const D2R = Math.PI / 180;
export const MAX_SPIN = 2.5; // rad/s cap on the displayed spin, so fast speeds don't turn planets into a blur

// r: display radius (solar view); P: sidereal orbital period (days); rot: sidereal rotation (days, negative = retrograde);
// tilt: obliquity (deg)
export const LOOK: Record<string, { r: number; P: number; rot: number; tilt: number; tex: string }> = {
  mercury: { r: 0.55, P: 87.97, rot: 58.65, tilt: 0.03, tex: "/planets/mercury.jpg" },
  venus: { r: 0.9, P: 224.7, rot: -243.0, tilt: 177.4, tex: "/planets/venus_atmosphere.jpg" },
  earth: { r: 1.0, P: 365.26, rot: 0.997, tilt: 23.44, tex: "/planets/earth_daymap.webp" },
  mars: { r: 0.7, P: 686.98, rot: 1.026, tilt: 25.19, tex: "/planets/mars.webp" },
  jupiter: { r: 2.4, P: 4332.6, rot: 0.414, tilt: 3.13, tex: "/planets/jupiter.webp" },
  saturn: { r: 2.0, P: 10759.2, rot: 0.444, tilt: 26.73, tex: "/planets/saturn.jpg" },
  uranus: { r: 1.4, P: 30688.5, rot: -0.718, tilt: 97.77, tex: "/planets/uranus.jpg" },
  neptune: { r: 1.35, P: 60182, rot: 0.671, tilt: 28.32, tex: "/planets/neptune.jpg" },
};

export type TexFn = (url: string, srgb?: boolean) => THREE.Texture;

/** Texture loader bound to a renderer (sRGB + max anisotropy); pass srgb = false for data maps such as alpha maps. */
export function textureLoader(renderer: THREE.WebGLRenderer): TexFn {
  const loader = new THREE.TextureLoader();
  return (url, srgb = true) => {
    const t = loader.load(url);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return t;
  };
}

function earthMaterial(day: THREE.Texture, night: THREE.Texture) {
  return new THREE.ShaderMaterial({
    uniforms: { dayTex: { value: day }, nightTex: { value: night }, sunPos: { value: new THREE.Vector3() } },
    vertexShader: `
      varying vec2 vUv; varying vec3 vN; varying vec3 vW;
      void main() {
        vUv = uv;
        vN = normalize(mat3(modelMatrix) * normal);
        vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      uniform sampler2D dayTex; uniform sampler2D nightTex; uniform vec3 sunPos;
      varying vec2 vUv; varying vec3 vN; varying vec3 vW;
      void main() {
        float l = dot(normalize(vN), normalize(sunPos - vW));
        vec3 day = texture2D(dayTex, vUv).rgb * max(l, 0.0) * 1.15;
        vec3 night = texture2D(nightTex, vUv).rgb * 1.3;
        gl_FragColor = vec4(mix(night, day, smoothstep(-0.12, 0.18, l)), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

function atmosphereMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: `
      varying vec3 vN; varying vec3 vV;
      void main() {
        vN = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vN; varying vec3 vV;
      void main() {
        float rim = pow(1.0 - max(dot(vN, vV), 0.0), 3.0);
        gl_FragColor = vec4(vec3(0.35, 0.6, 1.0) * rim * 1.4, rim);
      }`,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
}

/** The Sun: textured and over-bright, so a bloom pass with a high threshold gives it a corona. */
export function createSun(r: number, tex: TexFn) {
  return new THREE.Mesh(new THREE.SphereGeometry(r, 64, 32),
    new THREE.MeshBasicMaterial({ map: tex("/planets/sun.jpg"), color: new THREE.Color(1.8, 1.45, 1.05) }));
}

export type Planet = {
  /** orbit carrier: position it on the orbit (and orient it if the scene's frame is not ecliptic = XZ) */
  root: THREE.Group;
  /** the planet sphere itself (for picking) */
  body: THREE.Mesh;
  /** advance spin (and the Moon) by dtDays simulated days over dtSec real seconds */
  advance(dtDays: number, dtSec: number): void;
  /** world position of the Sun, for Earth's day/night terminator (default: the origin) */
  setSunPos(p: THREE.Vector3): void;
};

export function createPlanet(key: string, r: number, tex: TexFn, segments: [number, number] = [64, 48]): Planet {
  const look = LOOK[key];
  const root = new THREE.Group();
  const tilt = new THREE.Group(); // axial tilt
  tilt.rotation.z = look.tilt * D2R;
  root.add(tilt);
  const sphere = (rr: number, s = segments) => new THREE.SphereGeometry(rr, s[0], s[1]);
  let body: THREE.Mesh;
  let extra: ((dtDays: number, spin: number) => void) | undefined;
  let sunUniform: { value: THREE.Vector3 } | undefined;
  if (key === "earth") {
    const mat = earthMaterial(tex("/planets/earth_daymap.webp"), tex("/planets/earth_nightmap.jpg"));
    sunUniform = mat.uniforms.sunPos;
    body = new THREE.Mesh(sphere(r), mat);
    const clouds = new THREE.Mesh(sphere(r * 1.015),
      new THREE.MeshStandardMaterial({ color: 0xffffff, alphaMap: tex("/planets/earth_clouds.jpg", false), transparent: true, depthWrite: false, roughness: 1 }));
    const atmo = new THREE.Mesh(sphere(r * 1.07), atmosphereMaterial());
    tilt.add(clouds, atmo);
    const moonOrbit = new THREE.Group();
    const moon = new THREE.Mesh(sphere(r * 0.27, [32, 24]), new THREE.MeshStandardMaterial({ map: tex("/planets/moon.jpg"), roughness: 1 }));
    moon.position.set(r * 2.6, 0, 0);
    moonOrbit.add(moon);
    root.add(moonOrbit);
    extra = (dtDays, spin) => {
      clouds.rotation.y += spin * 1.15;
      moonOrbit.rotation.y += (2 * Math.PI * dtDays) / 27.32;
      moon.rotation.y = -moonOrbit.rotation.y; // tidally locked: the same face towards Earth
    };
  } else {
    body = new THREE.Mesh(sphere(r), new THREE.MeshStandardMaterial({ map: tex(look.tex), roughness: 0.95, metalness: 0 }));
  }
  if (key === "saturn") {
    const inner = r * 1.25, outer = r * 2.3;
    const rg = new THREE.RingGeometry(inner, outer, 128, 1);
    const pos = rg.attributes.position, uv = rg.attributes.uv;
    for (let i = 0; i < pos.count; i++) { // map the 1-D ring texture radially
      const rr = Math.hypot(pos.getX(i), pos.getY(i));
      uv.setXY(i, (rr - inner) / (outer - inner), 0.5);
    }
    const ringMesh = new THREE.Mesh(rg, new THREE.MeshStandardMaterial({ map: tex("/planets/saturn_ring_alpha.png"), transparent: true,
      side: THREE.DoubleSide, depthWrite: false, roughness: 1 }));
    ringMesh.rotation.x = -Math.PI / 2;
    tilt.add(ringMesh);
  }
  tilt.add(body);
  return {
    root,
    body,
    advance(dtDays, dtSec) {
      const spinWanted = (2 * Math.PI * dtDays) / look.rot;
      const spin = Math.sign(spinWanted) * Math.min(Math.abs(spinWanted), MAX_SPIN * dtSec);
      body.rotation.y += spin;
      extra?.(dtDays, spin);
    },
    setSunPos(p) { sunUniform?.value.copy(p); },
  };
}
