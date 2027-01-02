// The brain engraved like a banknote. Every line is a thread that arrives from an app, wraps the brain and leaves as the answer.
import * as THREE from 'three';
import { APPS, brain, groove, ease } from './field.js';
const PER = 12, N = APPS.length * PER, A = 420, TOP = 1.27, BOT = -1.12, IN = 40;

const VERT = `attribute vec3 nxt; attribute vec4 dat; attribute float ink; varying float vI; uniform float px; varying float vA,vU; varying float vW;
void main(){ vec4 p=modelViewMatrix*vec4(position,1.), q=modelViewMatrix*vec4(nxt,1.); vec2 d=q.xy-p.xy; d=length(d)>1e-6?normalize(d):vec2(1.,0.); p.xy+=vec2(-d.y,d.x)*dat.x*dat.y*.5*px; vA=dat.z; vI=ink; vU=dat.w; gl_Position=projectionMatrix*p; }`;
const FRAG = `uniform vec3 cols[10]; uniform float lit[10]; uniform float t; uniform vec3 quiet,spark; uniform float any,busy; varying float vA,vU,vI;
void main(){ int i=int(vA+.5); vec3 c=cols[0]; float l=lit[0]; for(int k=1;k<10;k++) if(k==i){c=cols[k];l=lit[k];} c*=1.-.5*vI; c=mix(c,quiet,any*(1.-l)*.82);
 float run=fract(vU*.5-t*.28+vA*.13), dash=smoothstep(.86,.97,run)*(1.-smoothstep(.985,1.,run)); c=mix(c,spark,dash*max(l*any,busy)*.75); gl_FragColor=vec4(c,1.); 
 #include <colorspace_fragment>
}`;
function ribbon(lines) {
  const n = lines.reduce((a, l) => a + l.p.length, 0), pos = new Float32Array(n * 6), nxt = new Float32Array(n * 6), dat = new Float32Array(n * 8), ink = new Float32Array(n * 2), idx = []; let o = 0;
  for (const l of lines) { l.o = o; l.p.forEach((_, i) => { const k = o + i; if (i < l.p.length - 1) idx.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 1, k * 2 + 3, k * 2 + 2); }); o += l.p.length; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('nxt', new THREE.BufferAttribute(nxt, 3)); g.setAttribute('dat', new THREE.BufferAttribute(dat, 4)); g.setAttribute('ink', new THREE.BufferAttribute(ink, 1)); g.setIndex(idx);
  g.write = (l) => { l.p.forEach((p, i) => { const e = i === l.p.length - 1, q = e ? l.p[i - 1] : l.p[i + 1]; for (const s of [0, 1]) { const k = (l.o + i) * 2 + s; pos.set(p, k * 3); nxt.set(e ? [2 * p[0] - q[0], 2 * p[1] - q[1], 2 * p[2] - q[2]] : q, k * 3); dat.set([s * 2 - 1, l.w[i], l.a, l.u[i]], k * 4); ink[k] = l.ink?.[i] ?? 0; } }); };
  lines.forEach(g.write); return g;
}
export function mount(canvas, { colors, tiles, theme }) {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); gl.setPixelRatio(2);
  const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -2000, 2000), body = new THREE.Group(), flat = new THREE.Group(); scene.add(body, flat);
  const mask = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }), rings = [], L = new THREE.Vector3(-.5, .75, .55).normalize();
  for (let r = 0; r < N; r++) {
    const y = TOP + (BOT - TOP) * (r + .5) / N, p = [], w = [], u = [], ink = [];
    for (let k = 0; k <= A; k++) {
      const a = k / A * Math.PI * 2 + Math.PI, c = Math.cos(a), s = Math.sin(a) * .74, ox = y < -.72 ? .8 : .1; let q = 2.1, hit = false;
      for (let i = 0; i < 60 && q > .02; i++) { const e = brain(ox + c * q, y, s * q); if (e < .003) { hit = true; break; } q -= Math.max(.004, e * .75); }
      p.push([ox + c * q, y, s * q]); u.push(k / A * 2); w.push(hit ? 1 : 0);
    }
    for (let k = 0; k <= A; k++) {
      const [x, , z] = p[k], e = .05, n = new THREE.Vector3(brain(x + e, y, z) - brain(x - e, y, z), brain(x, y + e, z) - brain(x, y - e, z), brain(x, y, z + e) - brain(x, y, z - e)).normalize();
      const gr = groove(x, y, z); ink[k] = gr; w[k] = w[k] ? Math.min(4.1, .7 + 1.4 * Math.max(0, .75 - n.dot(L)) + 3 * gr * gr) : 0;
    }
    rings.push({ p, w, u, ink, a: Math.floor(r / PER) });
  }
  const uni = { cols: { value: APPS.map((a) => new THREE.Color(colors[a])) }, lit: { value: APPS.map(() => 0) }, t: { value: 0 }, any: { value: 0 }, busy: { value: 0 }, quiet: { value: new THREE.Color() }, spark: { value: new THREE.Color() }, px: { value: 1 } };
  const mat = new THREE.ShaderMaterial({ uniforms: uni, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide });
  const mat2 = mat.clone(); mat2.uniforms = { ...uni, px: { value: 1 } };
  const lineMesh = new THREE.Mesh(ribbon(rings), mat); body.add(lineMesh);
  const mp = [], mi = []; rings.forEach((r, i) => r.p.forEach((p, k) => { mp.push(...p); if (i < N - 1 && k < A) { const a = i * (A + 1) + k, b = a + A + 1; mi.push(a, b, a + 1, a + 1, b, b + 1); } }));
  const mg = new THREE.BufferGeometry(); mg.setAttribute('position', new THREE.Float32BufferAttribute(mp, 3)); mg.setIndex(mi); const mm = new THREE.Mesh(mg, mask); mm.scale.setScalar(.988); mm.renderOrder = -1; body.add(mm);
  const wires = rings.map((r) => ({ p: Array.from({ length: IN }, () => [0, 0, 0]), w: Array(IN).fill(1), u: Array.from({ length: IN }, (_, i) => i / IN * 2 - 2), a: r.a }));
  const outs = rings.map((r) => ({ p: Array.from({ length: IN }, () => [0, 0, 0]), w: Array(IN).fill(1), u: Array.from({ length: IN }, (_, i) => 1 + i / IN * 2), a: r.a }));
  const fg = ribbon([...wires, ...outs]), fm = new THREE.Mesh(fg, mat2); fm.frustumCulled = lineMesh.frustumCulled = false; flat.add(fm);
  let W, H, S; const size = () => { W = canvas.clientWidth; H = canvas.clientHeight; gl.setSize(W, H, false); Object.assign(cam, { left: 0, right: W, top: 0, bottom: -H }); cam.updateProjectionMatrix(); S = Math.min(W * .235, H * .35); };
  new ResizeObserver(size).observe(canvas); size();
  const m = new THREE.Matrix4(), look = { x: 0, y: 0 };
  return { canvas, frame(ms, dt, st) {
    const cx = W * .52, cy = -H * .49; look.x = ease(look.x, st.aim.x, dt, 3); look.y = ease(look.y, st.aim.y, dt, 3);
    body.position.set(cx, cy, 0); body.scale.setScalar(S); body.rotation.set(.32 - look.y * .12, -.3 + Math.sin(ms / 4200) * .1 + look.x * .22, 0); body.updateMatrixWorld(); uni.px.value = 1; m.copy(body.matrixWorld);
    const e = m.elements, r0 = canvas.getBoundingClientRect(), box = tiles.map((t) => { const r = t.getBoundingClientRect(); return [r.right - r0.left + 14, -(r.top + r.height / 2 - r0.top)]; });
    rings.forEach((r, i) => {
      let lo = 1e9, hi = -1e9, P, Q; for (let k = 0; k < A; k += 3) { if (!r.w[k]) continue; const [x, y, z] = r.p[k], sx = e[0] * x + e[4] * y + e[8] * z + e[12]; if (sx < lo) { lo = sx; P = r.p[k]; } if (sx > hi) { hi = sx; Q = r.p[k]; } }
      if (!P) return; const Y = ([x, y, z]) => e[1] * x + e[5] * y + e[9] * z + e[13], j = i % PER - (PER - 1) / 2;
      const bez = (l, x0, y0, x1, y1, b = .5) => { for (let k = 0; k < IN; k++) { const t = k / (IN - 1), q = 1 - t, bx = x0 + (x1 - x0) * b, dx = x1 - (x1 - x0) * b; l.p[k][0] = q * q * q * x0 + 3 * q * q * t * bx + 3 * q * t * t * dx + t * t * t * x1; l.p[k][1] = q * q * q * y0 + 3 * q * q * t * y0 + 3 * q * t * t * y1 + t * t * t * y1; l.p[k][2] = -900; } fg.write(l); };
      const [bx, by] = box[r.a]; bez(wires[i], bx, by + j * -1.6, lo + 1, Y(P)); bez(outs[i], hi - 1, Y(Q), W + 40, cy + (i - N / 2) * -.52, .55);
    });
    for (const k of ['position', 'nxt', 'dat']) fg.attributes[k].needsUpdate = true;
    uni.t.value = ms / 1000; uni.quiet.value.set(theme() === 'dark' ? '#3a404d' : '#c9ccd6'); uni.spark.value.set(theme() === 'dark' ? '#ffffff' : '#13151b'); uni.any.value = ease(uni.any.value, st.active.size ? 1 : 0, dt, 5); uni.busy.value = ease(uni.busy.value, st.busy ? 1 : 0, dt, 5);
    APPS.forEach((a, i) => (uni.lit.value[i] = ease(uni.lit.value[i], st.active.has(a) ? 1 : 0, dt, 6))); gl.render(scene, cam);
  } };
}
