// Rat Synth Jam for the web: a three.js port of the Blender scene + rat_synth_jam.py game.
// The scene stays Z-up (exported with export_yup=False), so every number from Blender is used as is.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import * as AU from './audio.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const $ = s => document.querySelector(s);
const V = a => new THREE.Vector3(a[0], a[1], a[2]);
const ease = (rate, dt) => 1 - Math.exp(-rate * dt);
const smooth = x => x * x * (3 - 2 * x);
const wrap = a => ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const now = () => performance.now() / 1000;
const BEAT = [[1,0,1],[0,0,1],[0,0,1],[0,0,1],[0,1,1],[0,0,1],[1,0,1],[0,0,1],[1,0,1],[0,0,1],[0,0,1],[1,0,1],[0,1,1],[0,0,1],[0,0,1],[0,1,1]];
const WIRE_MATS = ['WireRed', 'WireOrange', 'WireYellow', 'WireGreen', 'WireBlue', 'WirePink', 'WireCream', 'WirePower'];
const LOW = ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma'];
const HIGH = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK'];
const NOTE_KEYS = {}; LOW.forEach((k, i) => NOTE_KEYS[k] = i); HIGH.forEach((k, i) => NOTE_KEYS[k] = i + 8);
const PICK_KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus', 'Equal'];
const IGNORE = ['Cable', 'Knob', 'Rat', 'NoteFx', 'Floor', 'LED', 'Flower'];

// ------------------------------------------------------------------ renderer
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.toneMapping = THREE.NoToneMapping;
const scene = new THREE.Scene();
const DAY_BG = new THREE.Color().setRGB(0.93, 0.87, 0.74), NIGHT_BG = new THREE.Color().setRGB(0.02, 0.025, 0.07);
scene.background = DAY_BG.clone();
const camera = new THREE.PerspectiveCamera(40, 1, 0.03, 80);
camera.up.set(0, 0, 1);
const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.0, 0.4, 1.05);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const orbit = new OrbitControls(camera, canvas);
orbit.enabled = false; orbit.enableDamping = true; orbit.maxPolarAngle = Math.PI * 0.49; orbit.minDistance = 0.4; orbit.maxDistance = 14;

function resize() {
  const w = innerWidth, h = innerHeight, a = w / h;
  renderer.setSize(w, h, false); composer.setSize(w, h);
  bloom.resolution.set(w / 2, h / 2);
  // RatCam: 30 mm lens on a 36 mm sensor (horizontal fit); portrait screens keep a sane vertical view
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(0.6 / Math.max(a, 0.8)));
  camera.aspect = a; camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

// ------------------------------------------------------------------ shaders
const NL = 12;
const shared = {
  uSun: { value: new THREE.Vector3(0, 0, 1) }, uSunCol: { value: new THREE.Color() }, uAmb: { value: new THREE.Color() },
  uNight: { value: 0 }, uInk: { value: new THREE.Color().setRGB(0.04, 0.03, 0.03) },
  uFog: { value: DAY_BG.clone() },
  uLP: { value: Array.from({ length: NL }, () => new THREE.Vector3(0, 0, -99)) },
  uLC: { value: Array.from({ length: NL }, () => new THREE.Color(0, 0, 0)) },
  uLD: { value: Array.from({ length: NL }, () => new THREE.Vector4(0, 0, -1, 0)) },
};
const VERT = /* glsl */`
varying vec3 vW; varying vec3 vN;
void main(){
  vec4 lp = vec4(position, 1.0); vec3 ln = normal;
#ifdef USE_INSTANCING
  lp = instanceMatrix * lp; ln = mat3(instanceMatrix) * ln;
#endif
  vec4 w = modelMatrix * lp; vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * ln);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// toon + world-space halftone (dominant-axis projection, dot radius from the light), like the HalftoneInk group
const FRAG = /* glsl */`
uniform vec3 uColor; uniform float uDot, uAmt, uPulse, uFloor;
uniform vec3 uSun, uSunCol, uAmb, uInk, uFog; uniform float uNight;
uniform vec3 uLP[${NL}]; uniform vec3 uLC[${NL}]; uniform vec4 uLD[${NL}];
varying vec3 vW; varying vec3 vN;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+1.0), f.x), f.y); }
void main(){
  vec3 N = normalize(vN); if (!gl_FrontFacing) N = -N;
  float sd = max(dot(N, uSun), 0.0);
  vec3 pl = vec3(0.0);
  for (int i = 0; i < ${NL}; i++){
    vec3 d = uLP[i] - vW; float r2 = max(dot(d, d), 0.6); vec3 L = d * inversesqrt(r2);
    float sp = 1.0;
    if (uLD[i].w > 0.0) sp = smoothstep(uLD[i].w, uLD[i].w + 0.03, dot(-L, uLD[i].xyz));
    pl += uLC[i] * (0.25 + 0.75 * max(dot(N, L), 0.0)) * sp / r2;
  }
  vec3 base = uColor;
  if (uFloor > 0.5){ float n = vnoise(vW.xy * 2.6) * 0.6 + vnoise(vW.xy * 9.0) * 0.4; base *= 1.0 - 0.09 * smoothstep(0.5, 0.85, n); }
  base *= 0.95 + 0.07 * vnoise(vW.xy * 37.0 + vW.z * 23.0);                  // grime / speckle
  base = mix(base, vec3(dot(base, vec3(0.3, 0.59, 0.11))), 0.3 * uNight);  // night desaturation
  float band = smoothstep(0.18, 0.3, sd) * 0.7 + sd * 0.3;
  vec3 col = base * (uAmb + uSunCol * band) + base * pl;
  // halftone
  vec3 an = abs(N);
  vec2 uv = (an.z >= an.x && an.z >= an.y) ? vW.xy : (an.x >= an.y ? vW.yz : vW.xz);
  uv = mat2(0.7071, -0.7071, 0.7071, 0.7071) * (uv * uDot);
  float d = length(fract(uv) - 0.5);
  float lit = clamp(band * 0.85 + dot(pl, vec3(0.3)) * 0.6 + (1.0 - uNight) * 0.1, 0.0, 1.0);
  float rad = sqrt(mix(1.0, 0.3, lit)) * 0.5 * uAmt;
  float w = fwidth(d);
  float dm = 1.0 - smoothstep(rad - w, rad + w, d);
  float px = 1.0 / max(length(fwidth(uv)), 1e-4);
  float fade = smoothstep(1.3, 3.2, px);
  float cov = mix(3.1416 * rad * rad * 0.7, dm, fade);
  vec3 dotc = col * 0.42 + uInk * 0.08;
  col = mix(col, dotc, cov * 0.92);
  col += uColor * uPulse * 1.3;
  float fog = smoothstep(7.0, 15.0, length(vW - cameraPosition));
  col = mix(col, uFog, fog);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;
function toonMat(c, dot = 150, amt = 1, floor = 0) {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, uColor: { value: new THREE.Color().setRGB(c[0], c[1], c[2]) }, uDot: { value: dot },
      uAmt: { value: amt }, uPulse: { value: 0 }, uFloor: { value: floor } },
    vertexShader: VERT, fragmentShader: FRAG,
  });
}
const OL_VERT = /* glsl */`
uniform float uT;
void main(){
  vec4 lp = vec4(position, 1.0); vec3 ln = normal; float k = 1.0;
#ifdef USE_INSTANCING
  lp = instanceMatrix * lp; ln = mat3(instanceMatrix) * ln; k = length(instanceMatrix[0].xyz);
#endif
  vec4 w = modelMatrix * lp;
  w.xyz += normalize(mat3(modelMatrix) * ln) * uT * k;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const OL_FRAG = /* glsl */`uniform vec3 uInk;
void main(){
  gl_FragColor = vec4(uInk, 1.0);
  #include <colorspace_fragment>
}`;
const olCache = new Map();
function outlineMat(t) {
  const k = t.toFixed(4);
  if (!olCache.has(k)) olCache.set(k, new THREE.ShaderMaterial({
    uniforms: { uT: { value: t }, uInk: shared.uInk }, vertexShader: OL_VERT, fragmentShader: OL_FRAG, side: THREE.BackSide,
  }));
  return olCache.get(k);
}

// ------------------------------------------------------------------ loading
const bar = $('#bar'), loadTxt = $('#loadtxt');
function progress(stage, got, total) {
  const mb = x => (x / 1048576).toFixed(1);
  bar.style.width = total ? `${Math.round(100 * got / total)}%` : bar.style.width;
  loadTxt.textContent = total ? `${stage} ${mb(got)} of ${mb(total)} MB` : `${stage} ${mb(got)} MB`;
}
async function getJSON(url) {
  const r = await fetch(url); return r.json();
}
const D = await getJSON('scene.json');
const loader = new GLTFLoader();
// Any normal host: scene.glb sits beside the page. On claude.ai it is an artifact asset, so fall back to that.
const onProgress = e => progress('Loading the jam room', e.loaded, e.lengthComputable ? e.total : 22470000);
const gltf = await loader.loadAsync('scene.glb', onProgress)
  .catch(() => loader.loadAsync('/_blob/9ab4c2f526625a386dd334283d89001a', onProgress));
loadTxt.textContent = 'Wiring it up';
await new Promise(r => setTimeout(r, 20));
const root = gltf.scene; scene.add(root);

// original Blender names (three sanitises dots away)
const byName = {};
const assoc = gltf.parser.associations, jn = gltf.parser.json.nodes;
root.traverse(o => { const a = assoc.get(o); if (a && a.nodes !== undefined) { o.userData.bn = jn[a.nodes].name; byName[o.userData.bn] = o; } });
const O = n => byName[n];

// materials
const MATS = {};
for (const [name, m] of Object.entries(D.mats)) {
  if (m.k === 'toon') MATS[name] = toonMat(m.c, m.dot, m.amt, name === 'FloorPaper' ? 1 : 0);
  else if (m.k === 'ink') MATS[name] = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(...m.c) });
  else MATS[name] = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(...m.c) });
  MATS[name].userData.base = m.c;
}
const fallback = toonMat([0.6, 0.6, 0.6]);
const solids = [], meshes = [];
root.traverse(o => { if (o.isMesh) meshes.push(o); });
for (const o of meshes) {
  const owner = o.userData.bn ? o : o.parent;
  const nm = owner.userData.bn || '';
  const mn = o.material && o.material.name;
  const mat = MATS[mn] || fallback;
  o.material = mat;
  const t = D.outline[nm];
  if (t && mn !== 'Ink' && !(mn || '').startsWith('LED')) {
    const ol = new THREE.Mesh(o.geometry, outlineMat(t)); ol.raycast = () => {}; o.add(ol);
  }
  if (!IGNORE.some(p => nm.startsWith(p)) && !nm.startsWith('RatStep') && o.geometry.attributes.position.count > 8) solids.push(o);
}
for (const s of solids) s.geometry.computeBoundsTree();
root.updateMatrixWorld(true);

// ------------------------------------------------------------------ meadow (GPU-instanced tufts + flowers from meadow.json)
try {
  const M = await getJSON('meadow.json');
  const meadow = new THREE.Group(); meadow.name = 'Meadow';
  const mm = n => { const m = MATS[n] || (MATS[n] = M.mats[n] ? toonMat(M.mats[n].c, M.mats[n].dot, M.mats[n].amt) : fallback);
    if (m !== fallback) m.side = THREE.DoubleSide; return m; };
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
  for (const [name, pr] of Object.entries(M.protos)) {
    const tr = M.inst[name]; if (!tr || !tr.length) continue;
    const parts = Object.entries(pr.groups).filter(([mn]) => mn !== 'Ink');
    const pos = new Float32Array(parts.reduce((a, [, v]) => a + v.length, 0));
    const g = new THREE.BufferGeometry(); let off = 0; const mats = [];
    parts.forEach(([mn, v], i) => { pos.set(v, off); g.addGroup(off / 3, v.length / 3, i); off += v.length; mats.push(mm(mn)); });
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.computeVertexNormals();
    const n = tr.length / 8;
    const im = new THREE.InstancedMesh(g, mats, n);
    for (let i = 0; i < n; i++) {
      const b = i * 8;
      _p.set(tr[b], tr[b + 1], tr[b + 2]); _q.setFromEuler(_e.set(tr[b + 3], tr[b + 4], tr[b + 5], 'XYZ'));
      _s.set(tr[b + 6], tr[b + 6], tr[b + 7]); im.setMatrixAt(i, _m.compose(_p, _q, _s));
    }
    im.computeBoundingSphere(); im.raycast = () => {}; meadow.add(im);
    if (pr.outline) {
      const ol = new THREE.InstancedMesh(g, outlineMat(pr.outline), n);
      ol.instanceMatrix = im.instanceMatrix; ol.boundingSphere = im.boundingSphere; ol.raycast = () => {}; meadow.add(ol);
    }
  }
  const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(M.ground, 3)); gg.computeVertexNormals();
  const gm = mm('MeadowGround').clone(); gm.uniforms = { ...gm.uniforms, ...shared }; gm.side = THREE.DoubleSide; gm.polygonOffset = true; gm.polygonOffsetFactor = -1; gm.polygonOffsetUnits = -2;
  const ground = new THREE.Mesh(gg, gm); ground.raycast = () => {}; meadow.add(ground);
  scene.add(meadow);
} catch (e) { console.warn('meadow not loaded', e); }

// ------------------------------------------------------------------ the rat
const rat = O('Rat');
for (const o of [rat, ...rat.children]) o.traverse(x => { if (x.userData.bn) x.rotation.reorder('ZYX'); });
const body = O('RatBodyPivot'), head = O('RatHeadPivot'), tail = O('RatTail_m');
const face = {};
for (const n of ['RatEyeL', 'RatEyeR', 'RatEyeShineL', 'RatEyeShineR', 'RatLidL', 'RatLidR', 'RatMouth', 'RatEarL', 'RatEarR',
  'RatEarInL', 'RatEarInR', 'RatCheekL', 'RatCheekR', 'RatShades']) {
  const o = O(n); if (o) face[n] = [o.position.clone(), o.rotation.clone(), o.scale.clone()];
}
// rubber-hose limbs (curves in Blender): rebuilt tubes every frame
const limbInk = new THREE.MeshBasicMaterial({ color: 0x0a0807, side: THREE.BackSide });
const limbs = {};
for (const [n, mat, r] of [['RatLegL', 'RatPants', 0.02], ['RatLegR', 'RatPants', 0.02], ['RatArmL', 'RatCoat', 0.022], ['RatArmR', 'RatCoat', 0.022]]) {
  const m = new THREE.Mesh(new THREE.BufferGeometry(), MATS[mat]);
  const ol = new THREE.Mesh(new THREE.BufferGeometry(), limbInk);
  rat.add(m); rat.add(ol); limbs[n] = { m, ol, r };
}
function setCurve(n, pts) {
  const L = limbs[n]; const c = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  L.m.geometry.dispose(); L.ol.geometry.dispose();
  L.m.geometry = new THREE.TubeGeometry(c, 10, L.r, 7); L.ol.geometry = new THREE.TubeGeometry(c, 10, L.r + 0.004, 7);
}

// notes that float up when he plays
const pool = [];
{
  const ink = new THREE.MeshBasicMaterial({ color: 0x0a0807, side: THREE.BackSide });
  for (let i = 0; i < 12; i++) {
    const g = new THREE.Group(), m = MATS[['WireRed', 'WireBlue', 'WireYellow', 'WireGreen'][i % 4]];
    const part = (geo, p, s) => { const a = new THREE.Mesh(geo, m); a.position.set(...p); a.scale.set(...s); g.add(a);
      const b = new THREE.Mesh(geo, ink); b.position.copy(a.position); b.scale.copy(a.scale).multiplyScalar(1.15); g.add(b); };
    part(new THREE.SphereGeometry(1, 16, 8), [0, 0, 0], [0.03, 0.02, 0.022]);
    part(new THREE.BoxGeometry(1, 1, 1), [0.024, 0, 0.055], [0.008, 0.008, 0.11]);
    part(new THREE.BoxGeometry(1, 1, 1), [0.042, 0, 0.1], [0.036, 0.008, 0.016]);
    g.scale.setScalar(0); g.rotation.order = 'ZYX'; scene.add(g); pool.push(g);
  }
}

// knobs, gear
const knobs = {};
for (const [n, k] of Object.entries(D.knobs)) {
  const o = O(n); if (!o) continue;
  knobs[n] = { o, base: o.matrixWorld.clone(), c: V(k.c), axis: V(k.axis).normalize(), set: 1e9 };
}
const newsynths = new Set(D.newsynths);
const baseScale = new Map();
const scaleOf = o => { if (!baseScale.has(o)) baseScale.set(o, o.scale.clone()); return baseScale.get(o); };

// lights
const LIGHTS = D.lights;
const lightIdx = { point: [], spot: [], glow: [] };
LIGHTS.slice(0, NL).forEach((l, i) => {
  shared.uLP.value[i].copy(V(l.p));
  (l.n.startsWith('ShowLight') ? lightIdx.point : l.n.startsWith('ShowSpot') ? lightIdx.spot : lightIdx.glow).push(i);
  if (l.t === 'SPOT') shared.uLD.value[i].w = Math.cos(l.cone / 2);
});
shared.uSun.value.copy(V(D.sun)).normalize();
const LEDS = [...Array(8)].map((_, i) => MATS['LED' + i]);

// ------------------------------------------------------------------ nav (A* over the baked floor map)
const nav = (() => {
  const n = D.nav, dec = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  return { X0: n.X0, Y0: n.Y0, S: n.S, NX: n.NX, NY: n.NY, g: dec(n.g), c: dec(n.c), t: dec(n.t) };
})();
const navCell = p => [Math.round((p.x - nav.X0) / nav.S), Math.round((p.y - nav.Y0) / nav.S)];
const inside = (i, j) => i >= 0 && i < nav.NX && j >= 0 && j < nav.NY;
const navFree = ([i, j]) => inside(i, j) && !nav.c[j * nav.NX + i];
const navOpen = ([i, j]) => inside(i, j) && !nav.g[j * nav.NX + i];
const navWorld = ([i, j]) => new THREE.Vector3(nav.X0 + i * nav.S, nav.Y0 + j * nav.S, 0);
function near(c, test, r) {
  if (test(c)) return c;
  for (let rr = 1; rr <= r; rr++) {
    let best = null;
    for (let di = -rr; di <= rr; di++) for (let dj = -rr; dj <= rr; dj++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== rr) continue;
      const cc = [c[0] + di, c[1] + dj];
      if (test(cc) && (!best || di * di + dj * dj < best[0])) best = [di * di + dj * dj, cc];
    }
    if (best) return best[1];
  }
  return null;
}
const navNear = (c, r = 20) => near(c, navOpen, 4) || near(c, navFree, r);
class Heap {
  constructor() { this.a = []; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a, top = a[0], last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i;
    if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } } return top; }
  get size() { return this.a.length; }
}
const pathCache = new Map();
function navPath(a, b) {
  const ca = navNear(navCell(a)), cb = navNear(navCell(b));
  if (!ca || !cb) return null;
  const key = ca + '|' + cb;
  if (pathCache.has(key)) return pathCache.get(key).map(p => p.clone());
  const { NX, g: G, c: K, t: T } = nav, id = (i, j) => j * NX + i;
  const D8 = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
  const gs = new Map([[id(...ca), 0]]), par = new Map(), h = new Heap(); h.push([0, ca[0], ca[1]]);
  const goal = id(...cb); let it = 0;
  while (h.size) {
    const [, ci, cj] = h.pop(); it++; const ck = id(ci, cj);
    if (ck === goal || it > 60000) break;
    const gc = gs.get(ck);
    for (const [di, dj, w] of D8) {
      const i2 = ci + di, j2 = cj + dj; if (!inside(i2, j2)) continue;
      const k = id(i2, j2); if (K[k]) continue;
      if (di && dj && (K[id(i2, cj)] || K[id(ci, j2)])) continue;
      const ng = gc + w * (T[k] ? 25 : G[k] ? 3 : 1);
      if (ng < (gs.has(k) ? gs.get(k) : 1e18)) {
        gs.set(k, ng); par.set(k, ck);
        const dx = Math.abs(i2 - cb[0]), dy = Math.abs(j2 - cb[1]);
        h.push([ng + 1.6 * (Math.max(dx, dy) + 0.414 * Math.min(dx, dy)), i2, j2]);
      }
    }
  }
  if (goal !== id(...ca) && !par.has(goal)) return null;
  const cells = [cb]; let k = goal; const start = id(...ca);
  while (k !== start) { k = par.get(k); cells.push([k % NX, Math.floor(k / NX)]); }
  cells.reverse();
  const onpath = new Set(cells.map(c => id(...c)));
  const roomy = ([i, j]) => inside(i, j) && (!T[id(i, j)] || onpath.has(id(i, j)));
  const los = (c1, c2) => { const n = 3 * Math.max(Math.abs(c2[0] - c1[0]), Math.abs(c2[1] - c1[1]));
    for (let q = 1; q < n; q++) { const tt = q / n; if (!roomy([Math.round(c1[0] + (c2[0] - c1[0]) * tt), Math.round(c1[1] + (c2[1] - c1[1]) * tt)])) return false; } return true; };
  const out = [cells[0]]; let i = 0;
  while (i < cells.length - 1) { let j = cells.length - 1; while (j > i + 1 && !los(cells[i], cells[j])) j--; out.push(cells[j]); i = j; }
  let pts = out.map(navWorld);
  const segOk = (path, fs) => { for (let q = 0; q < path.length - 1; q++) for (const f of fs) if (!roomy(navCell(path[q].clone().lerp(path[q + 1], f)))) return false; return true; };
  for (let r = 0; r < 3 && pts.length >= 3; r++) {
    const sm = [pts[0]];
    for (let q = 0; q < pts.length - 1; q++) sm.push(pts[q].clone().lerp(pts[q + 1], 0.25), pts[q].clone().lerp(pts[q + 1], 0.75));
    sm.push(pts[pts.length - 1]);
    if (segOk(sm, [0, 0.2, 0.4, 0.6, 0.8])) pts = sm; else break;
  }
  const F24 = [...Array(23)].map((_, q) => (q + 1) / 24);
  if (!segOk(pts, F24)) { pts = out.map(navWorld); if (!segOk(pts, F24)) pts = cells.filter((_, q) => q % 2 === 0).map(navWorld).concat([navWorld(cells[cells.length - 1])]); }
  pathCache.set(key, pts.map(p => p.clone()));
  return pts;
}

// ------------------------------------------------------------------ game state
const data = D.data, order = D.order.filter(k => data[k]);
const S = {
  cur: order[0], pos: null, heading: 0, headingGoal: 0, hop: null, runPhase: 0, runW: 0,
  noteI: 3, noteT: 9, handU: 0.4, stomp: 'L', twist: 0, twistT: 9, autoTwist: 0,
  pulses: Object.fromEntries(WIRE_MATS.map(m => [m, 0])), beatOn: false, beatStep: 0, beatNext: 0, bpm: 112,
  auto: false, autoNext: 0, autoHopAt: 0, jumpV: 0, jumpZ: 0, land: 0, thump: {}, spk: 0,
  keys: new Set(), camOff: 0.35, camDist: 1.75, filt: Object.fromEntries(Object.keys(data).map(k => [k, 0.6])),
  nextBlink: now() + 2, blinkT: 9, nextTwitch: now() + 1.5, twitchT: 9, twitchSide: 'L',
  night: false, nightF: 0, showTrig: 0, fx: [], lf: Array(6).fill(0), ledHit: Array(8).fill(0), showK: 0,
  free: false, started: false,
};
{ const sp = data[S.cur]; S.pos = V(sp.spot); S.heading = S.headingGoal = sp.heading; [S.autoOff, S.autoPitch] = sp.cam || [0.35, 62]; }
const C = { tgt: S.pos.clone().add(new THREE.Vector3(0, 0, 0.35)), rot: null, d: 1.75, lift: 0, air: 0, airYaw: S.heading, yawS: S.heading,
  autoOffS: S.autoOff, pitchS: S.autoPitch, dodge: 0, dodgeGoal: 0, airDy: 0, airDyGoal: 0, airDp: 0, airDpGoal: 0, tick: 0, wantD: 1.75 };

function makeLeg(kind, pts) {
  pts = pts.map(p => p.clone());
  if (kind === 'run') {
    const clean = [pts[0]];
    for (const p of pts.slice(1)) if (p.distanceTo(clean[clean.length - 1]) > 0.01) clean.push(p);
    pts = clean.length > 1 ? clean : [pts[0], pts[pts.length - 1]];
    const cum = [0]; for (let k = 0; k < pts.length - 1; k++) cum.push(cum[k] + pts[k + 1].distanceTo(pts[k]));
    const v = 1.15, L = cum[cum.length - 1], ta = Math.min(0.22, L / v);
    return { kind, pts, cum, dur: Math.max(0.15, L / v + ta), v, ta };
  }
  const dz = Math.abs(pts[1].z - pts[0].z);
  return { kind: 'jump', pts, cum: [0], dur: 0.32 + dz * 0.25, hh: 0.1 + dz * 0.45 };
}
function hopPos() {
  const h = S.hop, leg = h.legs[h.li], u = Math.min(h.lt / leg.dur, 1), pts = leg.pts;
  if (leg.kind === 'jump') { const s = smooth(u), p = pts[0].clone().lerp(pts[1], s); p.z += 4 * leg.hh * s * (1 - s); return p; }
  const cum = leg.cum, L = cum[cum.length - 1], tt = Math.min(h.lt, leg.dur), v = leg.v, ta = leg.ta, Dd = leg.dur;
  let s;
  if (ta <= 1e-4) s = L * u; else if (tt < ta) s = v * tt * tt / (2 * ta); else if (tt < Dd - ta) s = v * (tt - ta / 2); else s = L - v * (Dd - tt) ** 2 / (2 * ta);
  s = clamp(s, 0, L);
  for (let k = 0; k < pts.length - 1; k++) if (cum[k + 1] >= s || k === pts.length - 2) {
    const seg = cum[k + 1] - cum[k], f = seg < 1e-6 ? 0 : (s - cum[k]) / seg;
    return pts[k].clone().lerp(pts[k + 1], clamp(f, 0, 1));
  }
  return pts[pts.length - 1].clone();
}
function moveState() {
  if (!S.hop) return [false, 0];
  const leg = S.hop.legs[S.hop.li];
  return leg.kind === 'jump' ? [false, Math.sin(Math.min(S.hop.lt / leg.dur, 1) * Math.PI)] : [true, 0];
}
function go(key) {
  if (key === S.cur && !S.hop) { S.jumpV = 1.1; return; }
  const d = data[key], here = S.hop ? hopPos() : S.pos.clone(), dest = V(d.spot), legs = [];
  let g0 = here.clone(); g0.z = 0;
  if (here.z > 0.03) {
    const ca = navNear(navCell(here)); g0 = ca ? navWorld(ca) : here.clone().add(new THREE.Vector3(0, -0.3, 0)); g0.z = 0;
    legs.push(makeLeg('jump', [here, g0]));
  }
  const onTool = dest.z > 0.03; let g1;
  if (onTool) { const cb = navNear(navCell(dest)); g1 = cb ? navWorld(cb) : dest.clone(); g1.z = 0; } else { g1 = dest.clone(); g1.z = 0; }
  const path = navPath(g0, g1), run = [g0, ...(path || []), g1];
  if (run[run.length - 1].distanceTo(run[0]) > 0.02) legs.push(makeLeg('run', run));
  if (onTool) legs.push(makeLeg('jump', [g1, dest]));
  if (!legs.length) legs.push(makeLeg('run', [g0, dest]));
  const h1 = S.heading + wrap(d.heading - S.heading);
  S.hop = { legs, li: 0, lt: 0, dest, h1, cam: d.cam || [0.35, 62] };
  C.dodgeGoal = 0; S.cur = key; S.autoOff = 0; S.autoPitch = 52;
  ui.sync();
}
function playNote(i) {
  const d = data[S.cur];
  AU.note(d.inst, i, S.filt[S.cur]);
  S.noteI = i; S.noteT = 0; S.handU = ((i % 8) / 7) * 0.8 + (i >= 8 ? 0.2 : 0);
  S.stomp = S.stomp === 'L' ? 'R' : 'L';
  S.pulses[WIRE_MATS[i % 7]] = 1; S.pulses.WirePower = 0.5;
  S.thump[S.cur] = 1; S.spk = 1; S.showTrig++;
  const o = pool.shift(); pool.push(o); S.fx = S.fx.filter(f => f.o !== o);
  rat.updateMatrixWorld();
  const start = new THREE.Vector3(rnd(-0.12, 0.12), 0.15, 0.55).applyMatrix4(rat.matrixWorld);
  S.fx.push({ o, age: 0, start, drift: new THREE.Vector3(rnd(-0.2, 0.2), rnd(-0.2, 0.2), 0) });
  ui.pad(i);
}
function beat(step) {
  const [k, s, h] = BEAT[step % 16]; AU.beatHit(k, s, h);
  if (k) { S.pulses.WireRed = Math.max(S.pulses.WireRed, 0.8); S.spk = 1; }
  if (k || s) S.showTrig++;
  if (s) S.pulses.WireBlue = Math.max(S.pulses.WireBlue, 0.8);
  if (h) S.pulses.WireYellow = Math.max(S.pulses.WireYellow, 0.35);
}

// ------------------------------------------------------------------ frame
let last = now(); const t0 = last;
function tick() {
  const tn = now(), dt = Math.min(tn - last, 0.05); last = tn; const t = tn - t0;
  if (S.hop) {
    const h = S.hop, prev = hopPos(); h.lt += dt;
    const leg = h.legs[h.li];
    if (h.lt >= leg.dur) {
      if (h.li < h.legs.length - 1) { h.lt -= leg.dur; h.li++; }
      else { S.pos = h.dest.clone(); S.hop = null; S.land = leg.kind === 'jump' ? 0.8 : 0.35; S.headingGoal = h.h1; C.dodgeGoal = 0; [S.autoOff, S.autoPitch] = h.cam; }
    }
    if (S.hop) {
      const mv = hopPos().sub(prev); mv.z = 0;
      S.runPhase += mv.length() / 0.13;
      if (mv.length() > 1e-4) S.heading += wrap(Math.atan2(-mv.x, mv.y) - S.heading) * ease(10, dt);
    }
  } else S.heading += wrap(S.headingGoal - S.heading) * ease(9, dt);
  if (S.jumpV || S.jumpZ > 0) { S.jumpV -= 4.5 * dt; S.jumpZ += S.jumpV * dt; if (S.jumpZ <= 0) { S.jumpZ = 0; S.jumpV = 0; S.land = 0.7; } }
  const tw = (S.keys.has('KeyE') ? 1 : 0) - (S.keys.has('KeyQ') ? 1 : 0);
  if (tw) { S.filt[S.cur] = clamp(S.filt[S.cur] + tw * dt * 0.6, 0, 1); S.twist += tw * dt * 3; S.twistT = 0; ui.tone(); }
  S.twistT += dt;
  if (S.auto) {
    if (tn >= S.autoNext) {
      S.autoNext = tn + 60 / S.bpm / 2 * pick([1, 1, 1, 2]);
      if (!S.hop && Math.random() < 0.85) {
        const inst = data[S.cur].inst;
        playNote(AU.DRUMS.has(inst) ? pick([0, 0, 1, 4, 2, 3]) : pick([0, 1, 2, 4, 5, 7, 8, 9]));
      }
    }
    if (tn >= S.autoHopAt && !S.hop) { go(pick(order.filter(k => k !== S.cur))); S.autoHopAt = tn + rnd(3, 6); }
    if (!S.hop && Math.random() < dt * 0.6 && data[S.cur].knobs.length) S.autoTwist = pick([-1, 1]) * rnd(0.6, 1.4);
    if (Math.abs(S.autoTwist) > 0.01) {
      const st = Math.sign(S.autoTwist) * Math.min(Math.abs(S.autoTwist), dt * 2.5);
      S.twist += st; S.autoTwist -= st; S.twistT = 0; S.filt[S.cur] = clamp(S.filt[S.cur] + st * 0.15, 0.1, 1); ui.tone();
    }
  }
  if (S.beatOn && tn >= S.beatNext) { beat(S.beatStep++); S.beatNext = Math.max(S.beatNext + 60 / S.bpm / 4, tn); }
  S.noteT += dt;
  pose(t, dt); animateGear(dt); updateFx(dt); updateWires(dt);
  if (!S.free) updateCamera(dt); else { orbit.target.lerp(rat.position.clone().add(new THREE.Vector3(0, 0, 0.3)), ease(3, dt)); orbit.update(); }
  lightShow(t, dt);
}

const mixv = (a, b, w) => a.map((x, i) => x + (b[i] - x) * w);
function pose(t, dt) {
  const d = data[S.cur];
  const base = S.hop ? hopPos() : S.pos.clone();
  const [running, air] = moveState();
  S.runW += ((running ? 1 : 0) - S.runW) * ease(10, dt); const rw = S.runW;
  const ph = S.runPhase * Math.PI;
  const bob = 0.016 * rw * (0.5 - 0.5 * Math.cos(2 * ph));
  rat.position.set(base.x, base.y, base.z + S.jumpZ + bob);
  rat.rotation.set(0, 0, S.heading);
  S.land = Math.max(0, S.land - dt * 4);
  const bp = (t * S.bpm / 60) % 1;
  const energy = 0.5 + (S.beatOn ? 0.5 : 0) + Math.max(0, 1 - S.noteT / 0.6) * 0.5;
  let nod = (1 - bp) ** 3 * energy, pl = Math.max(0, 1 - S.noteT / 0.22);
  nod *= 1 - 0.75 * rw; pl *= 1 - 0.7 * rw;
  const squash = 1 - 0.12 * S.land + 0.06 * air + 0.04 * Math.cos(2 * ph) * rw;
  body.scale.set(1 / Math.sqrt(squash), 1 / Math.sqrt(squash), squash);
  body.position.set(0, 0, 0.001 + 0.012 * nod + 0.01 * pl);
  const lean = 0.12 * pl + 0.06 * nod;
  const bodyIdle = [lean - 0.2 * air, 0, Math.sin(t * 2.1) * 0.06 + (S.stomp === 'L' ? 0.12 * pl : -0.12 * pl) * 0.4];
  const bodyRun = [-0.2, Math.sin(ph) * 0.1, Math.sin(ph) * 0.08];
  const headIdle = [-(S.beatOn ? 0.5 : 0.35) * nod - 0.1 * pl + 0.15 * air, Math.sin(t * 1.1) * 0.08, Math.sin(t * 0.7) * 0.12];
  const headRun = [0.12 + 0.06 * Math.cos(2 * ph), 0, -Math.sin(ph) * 0.1];
  body.rotation.set(...mixv(bodyIdle, bodyRun, rw)); head.rotation.set(...mixv(headIdle, headRun, rw));
  if (tail) { const r = mixv([0.3 * air, 0, Math.sin(t * 2.6) * 0.35], [0.3 * air + 0.25, 0, Math.sin(ph) * 0.6], rw); tail.rotation.set(r[0], r[1], r[2]); }
  rat.updateMatrix(); body.updateMatrix();
  const inv = rat.matrix.clone().invert(), bm = body.matrix;
  const L = (x, y, z) => new THREE.Vector3(x, y, z);
  for (const [side, sx] of [['L', -1], ['R', 1]]) {
    let lift = 0; if (d.stand && S.stomp === side) lift = 0.06 * pl;
    let foot = L(sx * 0.055, 0.01, 0.022 + lift + 0.08 * air);
    if (rw > 0.001) {
      const sp = ph + (side === 'L' ? 0 : Math.PI), liftR = 0.045 * (0.5 + 0.5 * Math.cos(sp)) ** 1.5;
      foot.lerp(L(sx * 0.05, 0.01 + 0.055 * Math.sin(sp), 0.022 + liftR), rw);
    }
    const hip = L(sx * 0.045, 0, 0.17).applyMatrix4(bm);
    const knee = hip.clone().add(foot).multiplyScalar(0.5).add(L(sx * 0.015, 0.03 + 0.04 * air, 0));
    setCurve('RatLeg' + side, [hip, knee, foot.clone().add(L(0, -0.01, 0.012))]);
    const fo = O('RatFoot' + side); if (fo) { fo.position.copy(foot); fo.rotation.set(-0.4 * air, 0, sx * 0.15); }
  }
  const k0 = V(d.keys[0]), k1 = V(d.keys[1]);
  const W = v => v.applyMatrix4(inv);
  const strike = L(0, 0, 0.03 * (1 - pl) + 0.005);
  const runRh = L(0.12, 0.05 + 0.07 * Math.sin(ph + Math.PI), 0.25 + 0.03 * Math.cos(ph));
  const runLh = L(-0.12, 0.05 + 0.07 * Math.sin(ph), 0.25 - 0.03 * Math.cos(ph));
  let rh, lh;
  if (running) { rh = (S.rhLast || runRh).clone(); lh = (S.lhLast || runLh).clone(); }
  else if (S.hop || d.stand) {
    const wave = Math.sin(t * 6) * 0.03;
    rh = L(0.14, 0.08, 0.5 + 0.08 * pl + wave); lh = L(-0.14, 0.08, 0.48 + 0.08 * nod - wave);
    if (S.hop) { rh = L(0.18, 0, 0.48); lh = L(-0.18, 0, 0.48); }
  } else if (d.inst === 'drumkit') {
    const up = 0.13 * (1 - pl), hitR = S.stomp === 'R';
    rh = W(k1.clone().add(L(0, 0, 0.02 + (hitR ? up : 0.14 + 0.02 * Math.sin(t * 9)))));
    lh = W(k0.clone().add(L(0, 0, 0.02 + (!hitR ? up : 0.14 + 0.02 * Math.sin(t * 9 + 1)))));
  } else if (d.inst === 'guitar') {
    lh = W(k1.clone().lerp(k0, 0.1 + 0.35 * S.handU).add(L(0, -0.02, 0)));
    rh = W(k0.clone().add(L(0.02, -0.04, 0.07 * (2 * pl - 1) * (pl > 0 ? 1 : 0) + 0.01 * Math.sin(t * 4))));
  } else if (d.inst === 'vocal') {
    rh = W(V(d.mic || d.keys[1]).add(L(0, 0, -0.06)));
    lh = L(-0.2, 0.08, 0.42 + 0.08 * pl + 0.04 * Math.sin(t * 5));
  } else {
    rh = W(k0.clone().lerp(k1, 0.35 + 0.65 * S.handU).add(strike));
    const kn = d.knobs.length ? knobs[nearestKnob(d)] : null;
    if (kn) {
      const grip = S.twistT < 0.4 ? 0.8 : 0;
      lh = W(kn.c.clone().add(L(Math.cos(S.twist * 2) * 0.012, Math.sin(S.twist * 2) * 0.012, 0.035 - 0.01 * grip)));
    } else lh = W(k0.clone().lerp(k1, 0.1 + 0.25 * ((S.noteI + 3) % 8) / 7).add(L(0, 0, 0.03 + 0.015 * Math.sin(t * 5))));
  }
  if (!running) { S.rhLast = rh.clone(); S.lhLast = lh.clone(); }
  if (rw > 0.001) { rh.lerp(runRh, rw); lh.lerp(runLh, rw); }
  for (const [side, sx, hand0] of [['L', -1, lh], ['R', 1, rh]]) {
    const sh = L(sx * 0.08, 0, 0.335).applyMatrix4(bm);
    let hand = hand0.clone(); const v = hand.clone().sub(sh);
    if (v.length() > 0.45) hand = sh.clone().add(v.normalize().multiplyScalar(0.45));
    const elbow = sh.clone().add(hand).multiplyScalar(0.5).add(L(sx * 0.05, -0.02, -0.035));
    setCurve('RatArm' + side, [sh, elbow, hand]);
    const ho = O('RatHand' + side); if (ho) ho.position.copy(hand);
  }
  animateFace(t, dt, pl, nod, d.inst);
}
function animateFace(t, dt, pl, nod, inst) {
  const tn = now();
  if (tn > S.nextBlink) { S.blinkT = 0; S.nextBlink = tn + rnd(1.8, 4.5); if (Math.random() < 0.2) S.nextBlink = tn + 0.25; }
  S.blinkT += dt;
  const closed = S.blinkT < 0.11 ? 1 : 0;
  const happy = (pl > 0.5 && (S.beatOn || S.auto)) || S.hop ? 1 : 0;
  if (tn > S.nextTwitch) { S.twitchT = 0; S.twitchSide = pick(['L', 'R']); S.nextTwitch = tn + rnd(1, 3.5); }
  S.twitchT += dt;
  const tw = Math.sin(S.twitchT * 40) * 0.35 * Math.max(0, 1 - S.twitchT / 0.35);
  const f = face;
  for (const s of ['L', 'R']) {
    let e = f['RatEye' + s]; if (e) { const k = Math.max(0.12, 1 - 0.88 * Math.max(closed, happy * 0.85)); O('RatEye' + s).scale.set(e[2].x, e[2].y, e[2].z * k); }
    e = f['RatEyeShine' + s]; if (e) O('RatEyeShine' + s).scale.copy(e[2]).multiplyScalar(closed || happy ? 0 : 1);
    e = f['RatLid' + s]; if (e) O('RatLid' + s).scale.set(e[2].x, e[2].y, 0.01 + 0.95 * closed);
    for (const part of ['RatEar', 'RatEarIn']) {
      const n = part + s; e = f[n]; if (!e) continue;
      const extra = s === S.twitchSide ? tw : 0, sx = s === 'L' ? -1 : 1, r = e[1];
      O(n).rotation.set(r.x + extra * 0.5 - 0.15 * nod, r.y, r.z + sx * (extra - 0.12 * nod));
    }
    e = f['RatCheek' + s]; if (e) O('RatCheek' + s).scale.copy(e[2]).multiplyScalar(1 + 0.5 * pl + 0.3 * happy);
  }
  let e = f.RatMouth;
  if (e) { const op = inst === 'vocal' && S.noteT < 0.7 ? 0.6 + 0.4 * Math.sin(t * 12) : 0; O('RatMouth').scale.set(e[2].x * (1 + 0.3 * op), e[2].y, e[2].z * (1 + 1.6 * pl + 5 * op)); }
  e = f.RatShades; if (e) { const r = e[1]; O('RatShades').rotation.set(r.x - 0.25 * nod - 0.2 * pl, r.y, r.z); }
}
function nearestKnob(d) {
  rat.updateMatrixWorld();
  const hs = new THREE.Vector3(-0.2, 0.2, 0.2).applyMatrix4(rat.matrixWorld);
  let best = null;
  for (const kn of d.knobs) { const k = knobs[kn]; if (k) { const dd = k.c.distanceTo(hs); if (!best || dd < best[0]) best = [dd, kn]; } }
  return best ? best[1] : null;
}
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _pi = new THREE.Matrix4();
function animateGear(dt) {
  const d = data[S.cur], active = d.knobs.length ? nearestKnob(d) : null, k = active && knobs[active];
  if (k) {
    const ang = -S.twist * 1.2;
    if (Math.abs(ang - k.set) > 1e-4) {
      k.set = ang;
      _m.makeTranslation(k.c.x, k.c.y, k.c.z).multiply(_m2.makeRotationAxis(k.axis, ang)).multiply(new THREE.Matrix4().makeTranslation(-k.c.x, -k.c.y, -k.c.z)).multiply(k.base);
      k.o.parent.updateMatrixWorld(); _pi.copy(k.o.parent.matrixWorld).invert();
      _m.premultiply(_pi).decompose(k.o.position, k.o.quaternion, k.o.scale);
    }
  }
  for (const key of Object.keys(S.thump)) {
    const v = S.thump[key], o = O(key);
    if (o && newsynths.has(key)) {
      const s = v < 1 ? 1 + 0.035 * Math.sin(Math.min(1, 1 - v) * Math.PI) : 1, b = scaleOf(o);
      o.scale.set(b.x * s, b.y * s, b.z * (1 + (s - 1) * 1.5));
    }
    S.thump[key] = Math.max(0, v - dt * 4);
    if (!S.thump[key]) { if (o && baseScale.has(o)) o.scale.copy(baseScale.get(o)); delete S.thump[key]; }
  }
  const spin = (S.cur === 'ReelToReel' ? 6 : 0) + (S.beatOn ? 2 : 0) + (S.auto ? 1 : 0);
  ['TapeReel0', 'TapeReel1'].forEach((n, i) => { const o = O(n); if (o) o.rotateY(spin * dt * (i ? 1.3 : 1)); });
  const bm = MATS.BeaconGlow; if (bm) bm.uniforms.uPulse.value = S.spk * 1.5;
  const b = O('HornBeacon'); if (b) b.scale.copy(scaleOf(b)).multiplyScalar(1 + 0.25 * S.spk);
  S.spk = Math.max(0, S.spk - dt * 6);
  for (const n of ['SpeakerL', 'SpeakerR']) { const o = O(n); if (o) o.scale.copy(scaleOf(o)).multiplyScalar(1 + 0.04 * S.spk); }
}
function updateFx(dt) {
  S.fx = S.fx.filter(f => {
    f.age += dt;
    if (f.age > 1.4) { f.o.scale.setScalar(0); return false; }
    const a = f.age / 1.4;
    f.o.position.copy(f.start).add(new THREE.Vector3(Math.sin(f.age * 9) * 0.03, 0, a * 0.55)).addScaledVector(f.drift, a);
    f.o.scale.setScalar(Math.min(1, f.age * 8) * (1 - a ** 3) * 1.4);
    f.o.rotation.set(0, Math.sin(f.age * 6) * 0.3, S.heading + Math.PI);
    return true;
  });
}
function updateWires(dt) {
  for (const m of WIRE_MATS) {
    const mat = MATS[m]; if (mat && mat.uniforms) mat.uniforms.uPulse.value = S.pulses[m] * 0.8;
    S.pulses[m] = Math.max(0, S.pulses[m] - dt * 2.2);
  }
}

// ---- camera: a port of update_camera (BVH raycasts stand in for Blender's scene.ray_cast)
const rc = new THREE.Raycaster(); rc.firstHitOnly = true;
function clearDist(headP, back, want) {
  rc.set(headP, back); rc.near = 0; rc.far = want;
  const hit = rc.intersectObjects(solids, false)[0];
  return hit ? Math.min(want, hit.distance - 0.08) : want;
}
const eulerQ = (pitchDeg, yaw) => new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(pitchDeg), 0, yaw, 'ZYX'));
const Z = new THREE.Vector3(0, 0, 1);
function updateCamera(dt) {
  const d = data[S.cur];
  const headP = rat.position.clone().add(new THREE.Vector3(0, 0, 0.36));
  const running = !!S.hop;
  C.air += ((running ? 1 : 0) - C.air) * ease(running ? 2.6 : 1.6, dt);
  const a = smooth(C.air);
  C.airYaw += wrap(S.heading - C.airYaw) * ease(0.7, dt);
  let tgt, rate;
  if (S.hop) {
    tgt = headP.clone(); rate = 10;
    const leg = S.hop.legs[S.hop.li], end = leg.pts[leg.pts.length - 1].clone(), lead = end.sub(headP); lead.z = 0;
    if (lead.length() > 0.5) lead.setLength(0.5);
    tgt.addScaledVector(lead, 0.7 * a).add(new THREE.Vector3(0, 0, -0.2 * a));
  } else { tgt = headP.clone().lerp(V(d.keys[0]).add(V(d.keys[1])).multiplyScalar(0.5), 0.25); rate = 5; }
  C.tgt.lerp(tgt, ease(rate, dt));
  const lag = C.tgt.clone().sub(headP); if (lag.length() > 0.3) C.tgt.copy(headP).add(lag.setLength(0.3));
  C.autoOffS += (S.autoOff - C.autoOffS) * ease(2.5, dt);
  C.yawS += wrap(S.heading - C.yawS) * ease(4, dt);
  C.dodge += (C.dodgeGoal - C.dodge) * ease(3, dt);
  const yaw0 = C.yawS + C.autoOffS + (S.camOff - 0.35) + C.dodge;
  if (!running) { C.airDyGoal = 0; C.airDpGoal = 0; }
  C.airDy += (C.airDyGoal - C.airDy) * ease(2, dt); C.airDp += (C.airDpGoal - C.airDp) * ease(2, dt);
  const yaw1 = C.airYaw + 0.35 + C.airDy + (S.camOff - 0.35);
  const yaw = yaw0 + wrap(yaw1 - yaw0) * a;
  C.pitchS += (S.autoPitch - C.pitchS) * ease(2.5, dt);
  const pitch = (C.pitchS - 24 * C.lift) * (1 - a) + (26 + C.airDp) * a;
  const want = eulerQ(pitch, yaw);
  const dist = S.camDist + (Math.max(2.5, S.camDist) - S.camDist) * a;
  C.rot = C.rot ? C.rot.slerp(want, ease(6 - 3 * a, dt)) : want.clone();
  if (a > 0.5) C.dodgeGoal = 0;
  const back = Z.clone().applyQuaternion(C.rot).normalize();
  if (C.tick++ % 3 === 0) {
    let wd = clearDist(headP, back, dist);
    if (a >= 0.5 && wd < dist * 0.8) {
      for (const [dy, dp] of [[0, -12], [0.7, 0], [-0.7, 0], [0.7, -14], [-0.7, -14], [1.4, 0], [-1.4, 0], [0, -22]]) {
        const yy = C.airDy + dy, pp = clamp(26 + C.airDp + dp, 3, 40);
        if (clearDist(headP, Z.clone().applyQuaternion(eulerQ(pp, C.airYaw + 0.35 + yy)), dist) >= dist * 0.9) { C.airDyGoal = clamp(yy, -2, 2); C.airDpGoal = pp - 26; break; }
      }
    } else if (a >= 0.5 && wd >= dist * 0.95 && C.tick % 30 === 0) C.airDpGoal *= 0.5;
    if (wd < 0.7 && S.hop && a < 0.5) {
      for (const [dy, dp] of [[0.6, 0], [-0.6, 0], [1.2, 0], [-1.2, 0], [0, -30], [1.8, 0], [-1.8, 0]]) {
        const q = eulerQ(Math.max(8, C.pitchS - 24 * C.lift + dp), yaw + C.dodge + dy);
        if (clearDist(headP, Z.clone().applyQuaternion(q), S.camDist) >= 0.9) { C.dodgeGoal = clamp(C.dodge + dy, -1.8, 1.8); break; }
      }
    }
    C.wantD = wd;
  }
  let wd = C.wantD;
  const blocked = wd < 1.0 && a < 0.5;
  C.lift += ((blocked ? 1 : 0) - C.lift) * ease(blocked ? 2.5 : 0.6, dt);
  wd = Math.max(0.6 + 0.9 * a, wd);
  C.d += (wd - C.d) * ease(wd < C.d ? 9 - 6.5 * a : 2.5 - 1.2 * a, dt);
  camera.position.copy(C.tgt).addScaledVector(back, C.d);
  camera.quaternion.copy(C.rot);
}

// ---- night + light show
const _c = new THREE.Color();
function setNight(f) {
  scene.background.copy(DAY_BG).lerp(NIGHT_BG, f); shared.uFog.value.copy(scene.background);
  shared.uAmb.value.setRGB(0.6, 0.6, 0.62).lerp(_c.setRGB(0.025, 0.03, 0.08), f);
  shared.uSunCol.value.setRGB(0.46, 0.45, 0.42).lerp(_c.setRGB(0.07, 0.08, 0.16), f);
  shared.uNight.value = f;
  bloom.enabled = f > 0.01; bloom.strength = 0.55 * f;
}
setNight(0);
const K4 = 0.07 / (4 * Math.PI * Math.PI);
function lightShow(t, dt) {
  const goal = S.night ? 1 : 0;
  S.nightF += (goal - S.nightF) * Math.min(1, 2 * dt); if (Math.abs(S.nightF - goal) < 0.002) S.nightF = goal;
  const nf = S.nightF; setNight(nf);
  while (S.showTrig > 0) { S.showTrig--; const j = S.showK % lightIdx.point.length; S.showK++; S.lf[j] = 1; S.ledHit[S.showK % 8] = 1; }
  for (let i = 0; i < S.lf.length; i++) S.lf[i] = Math.max(0, S.lf[i] - dt * 3);
  const hit = Math.max(...S.lf);
  lightIdx.point.forEach((li, i) => { const l = LIGHTS[li]; shared.uLC.value[li].setRGB(...l.c).multiplyScalar(nf * (40 + 160 * S.lf[i]) * K4); });
  lightIdx.spot.forEach((li, i) => {
    const l = LIGHTS[li], a = t * (0.5 + 0.17 * i) + i * 2.1;
    const tg = new THREE.Vector3(1.95 + Math.cos(a) * 1.6, -0.45 + Math.sin(a * 1.3) * 1.6, 0);
    const dir = tg.sub(shared.uLP.value[li]).normalize(); const ld = shared.uLD.value[li]; ld.set(dir.x, dir.y, dir.z, ld.w);
    shared.uLC.value[li].setRGB(...l.c).multiplyScalar(nf * (300 + 220 * hit) * K4 * 4);
  });
  lightIdx.glow.forEach(li => { const l = LIGHTS[li]; shared.uLC.value[li].setRGB(...l.c).multiplyScalar(nf * (30 + 15 * hit) * K4); });
  LEDS.forEach((m, i) => {
    if (!m) return;
    S.ledHit[i] = Math.max(0, S.ledHit[i] - dt * 4);
    const rate = 2 + i * 0.9;
    const on = Math.sin(t * rate * 6.283 + i * 1.7) + Math.sin(t * rate * 2.3 + i) > 0.3 ? 1 : 0;
    const v = (0.15 + 0.35 * on) * (1 - nf) + (0.35 + 1.4 * on) * nf + 2.5 * S.ledHit[i];
    const c = m.userData.base; m.color.setRGB(c[0] * v, c[1] * v, c[2] * v);
  });
}

// ------------------------------------------------------------------ input + UI
const ui = (() => {
  const strip = $('#strip'), pads = $('#pads'), tone = $('#tone');
  strip.innerHTML = order.map((k, i) => `<button data-k="${i}"><b>${i < 12 ? (i < 9 ? i + 1 : ['0', '-', '='][i - 9]) : ''}</b>${data[k].label}</button>`).join('');
  const keyLbl = ['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', 'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K'];
  pads.innerHTML = [8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6, 7].map(i => `<button data-n="${i}"><span>${keyLbl[i]}</span></button>`).join('');
  strip.addEventListener('click', e => { const b = e.target.closest('button'); if (b) { start(); go(order[+b.dataset.k]); b.blur(); } });
  pads.addEventListener('pointerdown', e => { const b = e.target.closest('button'); if (b) { e.preventDefault(); start(); playNote(+b.dataset.n); } });
  tone.addEventListener('input', () => { S.filt[S.cur] = tone.value / 100; S.twist += 0.15; S.twistT = 0; });
  const tg = (id, fn) => $(id).addEventListener('click', e => { start(); fn(); e.currentTarget.blur(); sync(); });
  tg('#bBeat', () => { S.beatOn = !S.beatOn; S.beatStep = 0; S.beatNext = now(); });
  tg('#bAuto', toggleAuto);
  tg('#bNight', () => { S.night = !S.night; });
  tg('#bFree', toggleFree);
  tg('#bHelp', () => $('#help').toggleAttribute('hidden'));
  tg('#bHide', () => document.body.classList.toggle('bare'));
  function sync() {
    strip.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', order[i] === S.cur));
    const cur = strip.querySelector('.on'); if (cur) cur.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    $('#now').textContent = data[S.cur].label;
    $('#bBeat').classList.toggle('on', S.beatOn); $('#bAuto').classList.toggle('on', S.auto);
    $('#bNight').classList.toggle('on', S.night); $('#bFree').classList.toggle('on', S.free);
    $('#bNight').textContent = S.night ? 'Day' : 'Night';
    tone.value = Math.round(S.filt[S.cur] * 100);
    tone.disabled = false;
  }
  const padEls = [...pads.children];
  return { sync, tone: () => { tone.value = Math.round(S.filt[S.cur] * 100); },
    pad(i) { const b = padEls.find(p => +p.dataset.n === i); if (b) { b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit'); } } };
})();
function toggleAuto() {
  S.auto = !S.auto;
  if (S.auto && !S.beatOn) { S.beatOn = true; S.beatStep = 0; S.beatNext = now(); }
  S.autoNext = now(); S.autoHopAt = now() + 4;
}
function toggleFree() {
  S.free = !S.free; orbit.enabled = S.free;
  if (S.free) { orbit.target.copy(rat.position).add(new THREE.Vector3(0, 0, 0.3)); }
  else C.rot = camera.quaternion.clone();
}
function start() {
  if (!S.started) { S.started = true; document.body.classList.add('playing'); }
  AU.audioStart();
}
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' && e.code !== 'Tab') return;
  const c = e.code;
  if (['Tab', 'Space', 'F1', 'ArrowLeft', 'ArrowRight', 'Slash'].includes(c)) e.preventDefault();
  if (!S.started) { start(); }
  AU.audioStart();
  S.keys.add(c);
  if (e.repeat && c !== 'KeyQ' && c !== 'KeyE') return;
  if (c in NOTE_KEYS) playNote(NOTE_KEYS[c]);
  else if (PICK_KEYS.includes(c) && PICK_KEYS.indexOf(c) < order.length) go(order[PICK_KEYS.indexOf(c)]);
  else if (c === 'ArrowRight' || c === 'Period') go(order[(order.indexOf(S.cur) + 1) % order.length]);
  else if (c === 'ArrowLeft' || c === 'Slash') go(order[(order.indexOf(S.cur) - 1 + order.length) % order.length]);
  else if (c === 'Space' && S.jumpZ <= 1e-4 && !S.hop) S.jumpV = 1.2;
  else if (c === 'KeyP') { S.beatOn = !S.beatOn; S.beatStep = 0; S.beatNext = now(); }
  else if (c === 'KeyL') S.night = !S.night;
  else if (c === 'Tab') toggleAuto();
  else if (c === 'KeyO') toggleFree();
  else if (c === 'F1') $('#help').toggleAttribute('hidden');
  else if (c === 'Escape') document.body.classList.toggle('bare');
  ui.sync();
});
addEventListener('keyup', e => S.keys.delete(e.code));
addEventListener('blur', () => S.keys.clear());
canvas.addEventListener('wheel', e => { if (S.free) return; e.preventDefault(); S.camDist = clamp(S.camDist * (e.deltaY < 0 ? 0.9 : 1.1), 0.7, 7); }, { passive: false });
canvas.addEventListener('contextmenu', e => e.preventDefault());
let drag = null;
canvas.addEventListener('pointerdown', e => { if (!S.free) { drag = e.clientX; canvas.setPointerCapture(e.pointerId); } });
canvas.addEventListener('pointermove', e => { if (drag !== null) { S.camOff -= (e.clientX - drag) * 0.006; drag = e.clientX; } });
canvas.addEventListener('pointerup', () => { drag = null; });
$('#go').addEventListener('click', () => { start(); ui.sync(); });
$('#watch').addEventListener('click', () => { start(); if (!S.auto) toggleAuto(); ui.sync(); });

// ------------------------------------------------------------------ go
ui.sync();
bar.style.width = '100%';
document.body.classList.add('ready');
loadTxt.textContent = 'Ready';
function frame() {
  tick();
  composer.render();
  requestAnimationFrame(frame);
}
frame();
window.__jam = { S, C, scene, camera, go, playNote, renderer };
