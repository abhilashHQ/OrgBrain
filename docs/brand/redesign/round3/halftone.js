// The brain printed in halftone. A small render of the brain sets the size of each mark, one colour per app.
import * as THREE from 'three';
import { APPS, brain, groove, owner, ease } from './field.js';
export function mount(canvas, { colors, theme }) {
  const g = canvas.getContext('2d'), gl = new THREE.WebGLRenderer(), CELL = 7, geo = new THREE.IcosahedronGeometry(1, 90), P = geo.attributes.position, d = new THREE.Vector3(), seen = new Map();
  for (let i = 0; i < P.count; i++) {
    d.fromBufferAttribute(P, i).normalize(); const key = `${d.x.toFixed(4)},${d.y.toFixed(4)},${d.z.toFixed(4)}`; let r = seen.get(key);
    if (r === undefined) { r = 1.9; for (let k = 0; k < 50; k++) { const e = brain(d.x * r, d.y * r, d.z * r); if (e < .003) break; r -= Math.max(.003, e * .6); } seen.set(key, r); }
    P.setXYZ(i, d.x * r, d.y * r, d.z * r);
  }
  const gr = new Float32Array(P.count); for (let i = 0; i < P.count; i++) gr[i] = groove(P.getX(i), P.getY(i), P.getZ(i)); geo.setAttribute('gr', new THREE.BufferAttribute(gr, 1));
  const who = new Float32Array(P.count); for (let i = 0; i < P.count; i += 3) { const w = owner((P.getX(i) + P.getX(i + 1) + P.getX(i + 2)) / 3, (P.getY(i) + P.getY(i + 1) + P.getY(i + 2)) / 3, (P.getZ(i) + P.getZ(i + 1) + P.getZ(i + 2)) / 3); who.fill(APPS.indexOf(w ?? 'memory'), i, i + 3); } geo.setAttribute('who', new THREE.BufferAttribute(who, 1));
  const mat = new THREE.ShaderMaterial({ side: THREE.DoubleSide,
    vertexShader: 'attribute float gr,who; varying float vG,vWho; varying vec3 o,v; void main(){ vG=gr; vWho=who; o=position; vec4 q=modelViewMatrix*vec4(position,1.); v=q.xyz; gl_Position=projectionMatrix*q;}',
    fragmentShader: `varying float vG,vWho; varying vec3 o,v; void main(){ vec3 n=normalize(cross(dFdx(v),dFdy(v))); if(n.z<0.) n=-n; float l=dot(n,normalize(vec3(-.5,.75,.6)));
      gl_FragColor=vec4(clamp((l*.42+.56)*(1.-.62*vG*vG),0.,1.),(floor(vWho+.5)+1.)/16.,length(o)/2.,1.);}` });
  const scene = new THREE.Scene(), body = new THREE.Mesh(geo, mat), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10); scene.add(body);
  let W, H, C, R, rt, buf, val, grow; const size = () => { W = canvas.clientWidth; H = canvas.clientHeight; canvas.width = W * 2; canvas.height = H * 2; C = Math.floor(W / CELL); R = Math.floor(H / CELL); rt = new THREE.WebGLRenderTarget(C * 2, R * 2, { magFilter: 1003, minFilter: 1003 }); buf = new Uint8Array(C * R * 16); val = new Float32Array(C * R); const s = 3.85; Object.assign(cam, { left: -s / 2, right: s / 2, top: s / 2 * R / C, bottom: -s / 2 * R / C }); cam.updateProjectionMatrix(); };
  new ResizeObserver(size).observe(canvas); size(); const look = { x: 0, y: 0 }, lit = Object.fromEntries(APPS.map((a) => [a, 0])); let any = 0, wave = 0;
  return { canvas, frame(ms, dt, st) {
    look.x = ease(look.x, st.aim.x, dt, 3); look.y = ease(look.y, st.aim.y, dt, 3); body.rotation.set(.16 - look.y * .15, -.35 + Math.sin(ms / 3800) * .22 + look.x * .3, 0); body.position.y = .1;
    gl.setRenderTarget(rt); gl.setClearColor(0, 0); gl.clear(); gl.render(scene, cam); gl.readRenderTargetPixels(rt, 0, 0, C * 2, R * 2, buf); gl.setRenderTarget(null);
    any = ease(any, st.active.size ? 1 : 0, dt, 5); wave = ease(wave, st.busy && !st.active.size ? 1 : 0, dt, 5); for (const a in lit) lit[a] = ease(lit[a], st.active.has(a) ? 1 : 0, dt, 5);
    g.setTransform(2, 0, 0, 2, 0, 0); g.clearRect(0, 0, W, H); const dark = theme() === 'dark', paths = {};
    for (let y = 0; y < R; y++) for (let x = 0; x < C; x++) {
      let l = 0, n = 0, id = 0; for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const k = (((R - 1 - y) * 2 + j) * C * 2 + x * 2 + i) * 4; if (buf[k + 3]) { l += buf[k] / 255; n++; id = Math.round(buf[k + 1] / 255 * 16) - 1;  } }
      const c = y * C + x, a = APPS[id], cover = n / 4; let t = n ? (dark ? Math.pow(l / n, 1.6) * 1.05 : Math.pow(1.02 - l / n, 1.15) * 1.85 + .26) : 0;
      if (n) { t = Math.min(1, t) * Math.min(1, cover * 1.4); t = t * (1 - any * (1 - lit[a]) * .42) + lit[a] * .35; t += wave * Math.max(0, Math.sin(ms / 190 - x * .16 - y * .06)) * .35; }
      val[c] = ease(val[c], Math.min(1, t), dt, 14); const s = val[c] * (CELL - 1.4); if (s < .7) continue; const key = n ? a : 'x'; if (key === 'x') continue; (paths[key] ??= new Path2D()).roundRect((x + .5) * CELL - s / 2, (y + .5) * CELL - s / 2, s, s, s * .24);
    }
    for (const a in paths) { g.fillStyle = colors[a]; g.globalAlpha = 1 - any * (1 - lit[a]) * .35; g.fill(paths[a]); } g.globalAlpha = 1;
  } };
}
