// The brain as a relief cut from stacked paper, one stack per app, with the real folds cut through the top sheets.
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { APPS, shapes, brain, owner, smax, ease } from './field.js';
const T = .1, LEVELS = 10, X0 = -1.75, X1 = 1.75, Y0 = -1.6, Y1 = 1.35, CS = .022;
export async function mount(canvas, { colors, logos, theme }) {
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); gl.setPixelRatio(2); gl.shadowMap.enabled = true; gl.shadowMap.type = THREE.PCFSoftShadowMap; gl.toneMapping = THREE.NoToneMapping;
  const scene = new THREE.Scene(), body = new THREE.Group(); scene.add(body, new THREE.HemisphereLight('#ffffff', '#eceeff', 2.35));
  const key = new THREE.DirectionalLight('#fff', 1.25); key.position.set(-4, 6, 6); key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 4; key.shadow.normalBias = .015; Object.assign(key.shadow.camera, { left: -2.5, right: 2.5, top: 2.5, bottom: -2.5 }); scene.add(key);
  const nx = Math.round((X1 - X0) / CS), ny = Math.round((Y1 - Y0) / CS), id = Array(nx * ny).fill(null), at = (f, x, y) => f[Math.min(ny - 1, Math.max(0, Math.round((y - Y0) / CS))) * nx + Math.min(nx - 1, Math.max(0, Math.round((x - X0) / CS)))];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) for (let z = 1.2; z > -.02; z -= .035) { const x = X0 + i * CS, y = Y0 + j * CS; if (brain(x, y, z) < 0) { id[j * nx + i] = owner(x, y, z) ?? id[j * nx + i - 1]; break; } }
  const hills = {};
  const levels = Array.from({ length: LEVELS }, (_, l) => { const f = new Float32Array(nx * ny); for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) f[j * nx + i] = brain(X0 + i * CS, Y0 + j * CS, .06 + l * .12); return f; });
  for (const a of APPS) {
    const g = new THREE.Group(), base = new THREE.Color(colors[a]); body.add(g); let soft = Float32Array.from(id, (v) => (v === a ? 1 : v ? 0 : .5));
    for (let pass = 0; pass < 7; pass++) { const n = soft.slice(); for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) { const k = j * nx + i; n[k] = (soft[k] * 2 + soft[k - 1] + soft[k + 1] + soft[k - nx] + soft[k + nx]) / 6; } soft = n; }
    let sx = 0, sy = 0, sn = 0, top = 0; id.forEach((v, k) => { if (v === a) { sx += X0 + (k % nx) * CS; sy += Y0 + Math.floor(k / nx) * CS; sn++; } }); let mid = [sx / sn, sy / sn], far = 9; const c0 = a === 'memory' ? [1.05, -.78] : mid; soft.forEach((v, k) => { const x = X0 + (k % nx) * CS, y = Y0 + Math.floor(k / nx) * CS, q = Math.hypot(x - c0[0], y - c0[1]) + (1 - v) * 1.5; if (q < far) { far = q; mid = [x, y]; } });
    for (let l = 0; l < LEVELS; l++) {
      const f = (x, y) => smax(at(levels[l], x, y), (.56 - at(soft, x, y)) * .16, .02), shape = shapes(f, X0, X1, Y0, Y1, CS); if (!shape.length) break;
      const c = base.clone().lerp(new THREE.Color('#ffffff'), Math.max(0, l - 1) * .018); if (!l) c.multiplyScalar(.92);
      const m = new THREE.Mesh(toCreasedNormals(new THREE.ExtrudeGeometry(shape, { depth: T - .012, bevelSize: .005, bevelThickness: .006, bevelSegments: 1, curveSegments: 1 }), .6), new THREE.MeshLambertMaterial({ color: c })); m.position.z = l * T; m.castShadow = m.receiveShadow = true; m.userData.c = c.clone(); g.add(m); for (let q = 0; q < 13; q++) if (at(levels[l], mid[0] + (q ? Math.cos(q) * .13 : 0), mid[1] + (q ? Math.sin(q) * .13 : 0)) < 0) top = (l + 1) * T;
    }
    const cv = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }), q = cv.getContext('2d'); q.fillStyle = '#fff'; q.beginPath(); q.arc(128, 128, 126, 0, 7); q.fill(); if (logos[a]) q.drawImage(logos[a], 66, 66, 124, 124); else { q.fillStyle = '#13151b'; q.beginPath(); q.moveTo(92, 70); q.lineTo(164, 70); q.lineTo(164, 188); q.lineTo(128, 160); q.lineTo(92, 188); q.fill(); }
    const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 8; const coin = new THREE.Mesh(new THREE.CylinderGeometry(.135, .135, .05, 48), [new THREE.MeshLambertMaterial({ color: '#dfe2ec' }), new THREE.MeshBasicMaterial({ map: tx }), new THREE.MeshBasicMaterial()]); coin.position.set(mid[0], mid[1], top + .04); coin.rotation.set(Math.PI / 2, Math.PI / 2, 0); coin.castShadow = true; g.add(coin); hills[a] = { g, v: 0, x: mid[0] };
  }
  const cam = new THREE.PerspectiveCamera(20, 1, .1, 60); const size = () => { const w = canvas.clientWidth, h = canvas.clientHeight; gl.setSize(w, h, false); cam.aspect = w / h; cam.position.set(0, 0, 12.6); cam.lookAt(0, 0, 0); cam.fov = 2 * Math.atan(Math.max(1.6, 2 / cam.aspect) / 12.6) * 57.3; cam.updateProjectionMatrix(); }; new ResizeObserver(size).observe(canvas); size();
  const look = { x: 0, y: 0 }, quiet = new THREE.Color();
  return { canvas, frame(ms, dt, st) {
    look.x = ease(look.x, st.aim.x, dt, 3); look.y = ease(look.y, st.aim.y, dt, 3); body.rotation.set(.3 - look.y * .1, -.34 + look.x * .2, 0); body.position.set(-.1, .12, -.5);
    for (const a in hills) { const h = hills[a], w = st.busy && !st.active.size ? Math.max(0, Math.sin(ms / 200 - h.x * 2.2)) * .12 : 0; h.v = ease(h.v, st.active.has(a) ? .24 : w, dt, 6); h.g.position.z = h.v; const fade = ease(h.fade ?? 0, st.active.size && !st.active.has(a) ? .62 : 0, dt, 5); if (Math.abs(fade - (h.fade ?? -1)) > .0005) { h.fade = fade; quiet.set(theme() === 'dark' ? '#3a404d' : '#d9dce6'); for (const m of h.g.children) if (m.userData.c) m.material.color.copy(m.userData.c).lerp(quiet, fade); } } gl.render(scene, cam);
  } };
}
