// The orgbrain object: one cord per company app, folded into a brain. One WebGL context draws every brain on a page.
import * as THREE from 'three';
import { D, CORDS } from './brain-data.js';

export const COLOR = { slack: '#7a45e0', linear: '#b4c92a', gmail: '#f0452f', hubspot: '#ff8a35', github: '#12a7a2', jira: '#2b5cf0', fireflies: '#ef5da8', confluence: '#4db4ee', google_drive: '#1f9d5c', memory: '#ffc02e' };
const dark = document.documentElement.dataset.theme === 'dark';
const calm = new URLSearchParams(location.search).has('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const V = (a) => new THREE.Vector3(...a);

const relax = (p, n = 4) => { for (let k = 0; k < n; k++) p = p.map((v, i) => i && i < p.length - 1 ? v.clone().multiplyScalar(.5).addScaledVector(p[i - 1], .25).addScaledVector(p[i + 1], .25) : v); return p; };
function decode(s) { const b = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); const i = new Int16Array(b.buffer); return Array.from({ length: i.length / 3 }, (_, k) => new THREE.Vector3(i[k * 3] / 20000, i[k * 3 + 1] / 20000, i[k * 3 + 2] / 20000)); }

// tube along points; `ao` darkens the side facing the middle so the folds read as deep
function tube(raw, rad, { seg = 1, sides = 10, center = new THREE.Vector3(0, 0, 0), taper = true } = {}) {
  const curve = new THREE.CatmullRomCurve3(raw, false, 'centripetal'), n = raw.length * seg, P = Array.from({ length: n + 1 }, (_, i) => curve.getPoint(i / n));
  const pos = [], nor = [], ao = [], uv = [], idx = [], N = new THREE.Vector3(), B = new THREE.Vector3(), T = new THREE.Vector3(), out = new THREE.Vector3();
  let len = 0; N.set(0, 1, 0);
  for (let i = 0; i <= n; i++) {
    T.subVectors(P[Math.min(n, i + 1)], P[Math.max(0, i - 1)]).normalize(); N.addScaledVector(T, -N.dot(T)); if (N.lengthSq() < 1e-5) N.set(T.y, -T.x, .01); N.normalize(); B.crossVectors(T, N);
    if (i) len += P[i].distanceTo(P[i - 1]);
    out.subVectors(P[i], center).normalize();
    const e = Math.min(i, n - i) / 5, r = rad * (taper && e < 1 ? Math.sqrt(Math.max(.0001, 1 - (1 - e) ** 2)) : 1);
    for (let j = 0; j <= sides; j++) {
      const a = j / sides * Math.PI * 2, x = Math.cos(a), y = Math.sin(a), nx = N.x * x + B.x * y, ny = N.y * x + B.y * y, nz = N.z * x + B.z * y;
      pos.push(P[i].x + nx * r, P[i].y + ny * r, P[i].z + nz * r); nor.push(nx, ny, nz);
      ao.push(nx * out.x + ny * out.y + nz * out.z); uv.push(len, j / sides);
      if (i < n && j < sides && Math.max(ao.at(-1), ao.at(-2) ?? 1) > -.45) { const q = i * (sides + 1) + j; idx.push(q, q + 1, q + sides + 1, q + 1, q + sides + 2, q + sides + 1); }
    }
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('aAo', new THREE.Float32BufferAttribute(ao, 1)); g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.userData.len = len; return g;
}

const GREY = new THREE.Color(dark ? '#30343c' : '#dfe1e8');
function cordMat(color, bez) {
  const u = { uHead: { value: -9 }, uLit: { value: 1 }, uGrey: { value: GREY }, uA: { value: V([0, 0, 0]) }, uB: { value: V([0, 0, 0]) }, uC: { value: V([0, 0, 0]) }, uE: { value: V([0, 0, 0]) }, uR: { value: .04 }, uTwist: { value: bez ? 46 : 24 } };
  const m = new THREE.MeshLambertMaterial({ color });
  m.userData.u = u; m.customProgramCacheKey = () => (bez ? 'cable' : 'cord');
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = `attribute float aAo; attribute vec2 aUv; varying float vAo; varying vec2 vU; uniform vec3 uA,uB,uC,uE; uniform float uR;
      vec3 bz(float t){float k=1.-t;return k*k*k*uA+3.*k*k*t*uB+3.*k*t*t*uC+t*t*t*uE;}
      vec3 bd(float t){float k=1.-t;return 3.*k*k*(uB-uA)+6.*k*t*(uC-uB)+3.*t*t*(uE-uC);}\n${s.vertexShader}`;
    if (bez) s.vertexShader = s.vertexShader.replace('#include <beginnormal_vertex>', `vec3 T=normalize(bd(aUv.x)); vec3 S=normalize(cross(T,vec3(0.,.02,1.))); vec3 W=cross(S,T); float an=aUv.y*6.28318; vec3 objectNormal=cos(an)*S+sin(an)*W;`).replace('#include <begin_vertex>', 'vec3 transformed=bz(aUv.x)+objectNormal*uR; vAo=1.; vU=aUv;');
    else s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvAo=aAo; vU=aUv;');
    s.fragmentShader = `varying float vAo; varying vec2 vU; uniform float uHead,uLit,uTwist; uniform vec3 uGrey;\n${s.fragmentShader}`
      .replace('#include <color_fragment>', `vec3 base=mix(uGrey,diffuseColor.rgb,uLit);
        float su=vU.x*uTwist, wv=abs(fract(vU.y*4.)-.5)*2., ch=fract(su+wv*.55), fw=fwidth(su)*1.5;
        float gr=smoothstep(.0,.22,ch)*smoothstep(1.,.72,ch), sd=smoothstep(.0,.12,min(wv,1.-wv)+.02);
        base*=mix(1.,.70+.34*gr*mix(.8,1.,sd),clamp(1.3-fw*2.2,0.,1.));
        diffuseColor.rgb=base*mix(${dark ? '.05' : '.10'},1.,smoothstep(-.3,.85,vAo));`)
      .replace('#include <emissivemap_fragment>', `float dd=uHead-vU.x; float glow=exp(-dd*dd*${bez ? '160.' : '7.'})*step(-9.,uHead-.001);
        totalEmissiveRadiance+=mix(diffuse,vec3(1.),.45)*glow*${dark ? '.95' : '.8'}*smoothstep(-.35,.6,vAo);`);
  };
  return m;
}

let gl, geo, scale = 1.5;
function shared() {
  if (gl) return;
  gl = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' }); gl.toneMapping = THREE.NoToneMapping; gl.setClearColor(0, 0);
  geo = { cords: {}, bez: null };
  for (const [k, [a, b]] of Object.entries(CORDS)) geo.cords[k] = [decode(a), decode(b)].map((q) => { const p = relax(q), g = tube(p, D * .53, { sides: 8 }); g.userData.ends = [p[0].clone(), p[p.length - 1].clone()]; return g; });
  // the cerebellum: approved memory, wound in tight layers
  const wind = (sx) => { const p = []; for (let i = 0; i <= 260; i++) { const t = i / 260, f = (t * 2 - 1) * 1.42, a = t * Math.PI * 2 * 9; const c = Math.cos(f); p.push(new THREE.Vector3(sx * .27 + Math.cos(a) * .285 * c, -.47 + Math.sin(f) * .255 - .05 * Math.sin(a), -.66 + Math.sin(a) * .34 * c)); } return p.reverse(); };
  geo.cords.memory = [1, -1].map((s) => { const p = wind(s), g = tube(p, .034, { center: V([s * .27, -.47, -.66]) }); g.userData.ends = [p[0].clone(), p[p.length - 1].clone()]; return g; });
  // the stem: a strand of every cord, twisted together
  geo.stem = Object.keys(COLOR).slice(0, 9).map((_, i) => { const p = []; for (let k = 0; k <= 26; k++) { const t = k / 26, a = i / 9 * Math.PI * 2 + t * 2.6, r = .125 - .035 * t; p.push(new THREE.Vector3(Math.cos(a) * r, -.18 - t * .92, -.2 - t * .16 + Math.sin(a) * r)); } return tube(p, .043, { center: V([0, -.6, -.28]), taper: false }); });
  const pos = [], ao = [], uv = [], ix = []; const n = 90, m = 12;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) { pos.push(0, 0, 0); ao.push(1); uv.push(i / n, j / m); if (i < n && j < m) { const q = i * (m + 1) + j; ix.push(q, q + m + 1, q + 1, q + 1, q + m + 1, q + m + 2); } }
  geo.bez = new THREE.BufferGeometry(); geo.bez.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.bez.setAttribute('normal', new THREE.Float32BufferAttribute(pos, 3)); geo.bez.setAttribute('aAo', new THREE.Float32BufferAttribute(ao, 1)); geo.bez.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2)); geo.bez.setIndex(ix);
}

const ease = (a, b, k) => a + (b - a) * k;
const views = new Set();
export class Brain {
  /* cables: [{ app, el, side }] tiles in the page that a cord runs to; fit: brain width as a share of canvas width or px; at: [x, y] centre, 0..1 */
  constructor(canvas, { cables = [], size = 520, at = [.5, .5], yaw = -1.32, sway = .22, pitch = .16, idle = true, floor = .2, onframe = null } = {}) {
    shared(); Object.assign(this, { canvas, cables, size, at, yaw, sway, pitch, idle, floor, onframe, t: 0, drag: 0, dragV: 0, px: 0, py: 0, pulses: [], lit: null, seen: true, ctx: canvas.getContext('2d') });
    this.scene = new THREE.Scene(); this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -20, 20); this.root = new THREE.Group(); this.scene.add(this.root);
    const key = new THREE.DirectionalLight('#fff', 2.1); key.position.set(-2.5, 4, 3.5); this.scene.add(key); const rim = new THREE.DirectionalLight('#fff', dark ? 1.1 : .5); rim.position.set(3, 1, -2); this.scene.add(rim, new THREE.HemisphereLight('#fff', dark ? '#4a5270' : '#8d86a8', dark ? 1.5 : 1.9));
    this.parts = {};
    for (const [k, gs] of Object.entries(geo.cords)) this.parts[k] = { m: gs.map((g) => { const m = new THREE.Mesh(g, cordMat(COLOR[k])); this.root.add(m); return m; }), lit: 1, want: 1 };
    const core = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), new THREE.MeshBasicMaterial({ color: dark ? '#0b0d11' : '#5a4a5e' })); core.scale.set(.6, .52, .92); core.position.set(0, .12, -.02); this.root.add(core);
    this.stem = geo.stem.map((g, i) => { const m = new THREE.Mesh(g, cordMat(Object.values(COLOR)[i])); this.root.add(m); return m; });
    this.cab = cables.map((c) => { const m = new THREE.Mesh(geo.bez, cordMat(COLOR[c.app], true)); m.frustumCulled = false; this.scene.add(m); const s = c.side, sg = s === 'left' ? -1 : 1, e = new THREE.Euler(pitch, yaw, 0), score = (p) => { const q = p.clone().applyEuler(e); return (s === 'top' ? q.y : s === 'bottom' ? -q.y : q.x * sg) + q.z * .2; };
      const rev = this.parts[c.app].m.map((k) => { const [a, b] = k.geometry.userData.ends; return score(b) > score(a); }); this.parts[c.app].rev = rev; return { app: c.app, el: c.el, get side() { return c.side; }, rev, m }; });
    this.io = new IntersectionObserver(([e]) => { this.seen = e.isIntersecting; }); this.io.observe(canvas);
    canvas.style.touchAction = 'pan-y';
    canvas.addEventListener('pointerdown', (e) => { this.grab = e.clientX; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => { if (this.grab != null) { this.dragV = (e.clientX - this.grab) * .008; this.drag += this.dragV; this.grab = e.clientX; } });
    for (const n of ['pointerup', 'pointercancel']) canvas.addEventListener(n, () => { this.grab = null; });
    views.add(this); if (views.size === 1) loop(); this.draw(0);
  }
  /* which apps keep their colour; null means all */
  light(apps) { this.lit = apps; for (const [k, p] of Object.entries(this.parts)) p.want = !apps || apps.includes(k) ? 1 : this.floor; if (calm) for (const p of Object.values(this.parts)) p.lit = p.want; }
  pulse(app, back = false) { if (!calm) this.pulses.push({ app, t: 0, back }); }
  destroy() { views.delete(this); this.io.disconnect(); }
  draw(dt) {
    const c = this.canvas, w = c.clientWidth, h = c.clientHeight, dpr = Math.min(devicePixelRatio || 1, scale); if (!w || !h) return;
    const W = Math.round(w * dpr), H = Math.round(h * dpr); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    this.t += dt; const size = typeof this.size === 'function' ? this.size(w, h) : this.size, at = typeof this.at === 'function' ? this.at(w, h) : this.at, s = 2.16 / size; // world units per px
    this.cam.left = -at[0] * w * s; this.cam.right = (1 - at[0]) * w * s; this.cam.top = at[1] * h * s; this.cam.bottom = -(1 - at[1]) * h * s; this.cam.updateProjectionMatrix();
    if (this.grab == null) { this.drag += this.dragV; this.dragV *= .94; this.drag *= Math.abs(this.dragV) < .002 ? .985 : 1; }
    this.root.rotation.set(this.pitch, this.yaw + (this.idle && !calm ? Math.sin(this.t * .32) * this.sway : 0) + this.drag, 0, 'XYZ'); this.root.updateMatrixWorld();
    for (const p of Object.values(this.parts)) { p.lit = ease(p.lit, p.want, Math.min(1, dt * 5)); p.m.forEach((m) => { m.material.userData.u.uLit.value = p.lit; m.material.userData.u.uHead.value = -9; }); }
    this.stem.forEach((m, i) => { const u = m.material.userData.u; u.uLit.value = this.parts[Object.keys(COLOR)[i]].lit; u.uHead.value = -9; });
    const box = c.getBoundingClientRect(), v = new THREE.Vector3(), n = new THREE.Vector3();
    for (const k of this.cab) {
      const u = k.m.material.userData.u, r = k.el.getBoundingClientRect(); k.m.visible = r.width > 0; if (!r.width) continue;
      const g = this.parts[k.app].m.map((m, i) => m.geometry.userData.ends[k.rev[i] ? 1 : 0]); const best = g[this.yaw < 0 ? 0 : 1].clone().applyMatrix4(this.root.matrixWorld);
      n.copy(best).setZ(0); if (n.lengthSq() < .02) n.set(k.side === 'left' ? -1 : 1, 0, 0); n.normalize();
      const X = (r[k.side === 'left' ? 'right' : k.side === 'right' ? 'left' : 'left'] + (k.side === 'left' || k.side === 'right' ? 0 : r.width / 2) - box.left - at[0] * w) * s, Y = -((k.side === 'top' ? r.bottom : k.side === 'bottom' ? r.top : r.top + r.height / 2) - box.top - at[1] * h) * s;
      const E = V([X, Y, .1]), dx = Math.abs(X - best.x), sg = k.side === 'left' ? 1 : k.side === 'right' ? -1 : 0;
      u.uE.value.copy(best); u.uA.value.copy(E); u.uB.value.set(X + sg * dx * .5, Y + (k.side === 'top' ? -.5 : k.side === 'bottom' ? .5 : 0), .5);
      u.uC.value.copy(best).addScaledVector(n, .3).setZ(best.z + .55); u.uR.value = D * .4; u.uLit.value = this.parts[k.app].lit; u.uHead.value = -9; u.uGrey.value = GREY;
    }
    this.pulses = this.pulses.filter((p) => { p.t += dt; const a = Math.min(1.3, p.t / .8); const cab = this.cab.find((k) => k.app === p.app); if (cab && a < 1.2) cab.m.material.userData.u.uHead.value = Math.max(0, a); const q = p.t - (cab ? .7 : 0); if (q > 0) this.parts[p.app].m.forEach((m, i) => { const l = m.geometry.userData.len, x = q / 1.5 * l; m.material.userData.u.uHead.value = this.parts[p.app].rev?.[i] ? Math.max(-8, l - x) : x; }); return p.t < 2.6; });
    gl.setPixelRatio(1); const need = gl.getSize(new THREE.Vector2()); if (need.x < W || need.y < H) gl.setSize(Math.max(need.x, W), Math.max(need.y, H), false);
    const full = gl.getSize(new THREE.Vector2()); gl.setViewport(0, full.y - H, W, H); gl.setScissor(0, full.y - H, W, H); gl.setScissorTest(true); gl.clear(); gl.render(this.scene, this.cam);
    if (this.onframe) { v.set(0, -1.1, -.36).applyMatrix4(this.root.matrixWorld); this.onframe(v.x / s + at[0] * w); }
    this.ctx.clearRect(0, 0, W, H); this.ctx.drawImage(gl.domElement, 0, 0, W, H, 0, 0, W, H);
  }
}
let last = 0, slow = 0;
function loop(now = 0) {
  const raw = now - last, dt = Math.min(.05, raw / 1000 || 0); last = now;
  if (raw > 26 && raw < 400) { if (++slow > 40 && scale > 1) { scale = 1; slow = 0; } } else slow = Math.max(0, slow - 1); // drop resolution on slow GPUs
  for (const v of views) if (v.seen) v.draw(dt);
  requestAnimationFrame(loop);
}
