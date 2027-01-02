import { APPS, COLOR, THREE, RoundedBoxGeometry, std, texture, mesh, chip, ease } from '../objects/scene.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';

// The brain as a distance field: negative inside. x runs front (left) to back, y up, z side to side.
const ell = (x, y, z, a, b, c) => { const k = Math.hypot(x / a, y / b, z / c), q = Math.hypot(x / a / a, y / b / b, z / c / c); return q ? k * (k - 1) / q : -Math.min(a, b, c); };
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k / 4; };
const smax = (a, b, k) => -smin(-a, -b, k);
const cerebrum = (x, y, z) => smin(smax(ell(x, y - .12, z, 1.52, 1.06, 1.12), -(y + .42), .35), ell(x + .32, y + .36, Math.abs(z) - .5, .92, .44, .44), .14);
const cerebellum = (x, y, z) => ell(x - .98, y + .56, z, .56, .4, .74);
const stem = (x, y, z) => { const t = Math.min(1, Math.max(0, -(y + .4) / .9)); return Math.hypot(x - .42 - t * .1, y + .4 + t * .9, z) - .2 + t * .04; };
const brain = (x, y, z) => Math.min(cerebrum(x, y, z), cerebellum(x, y, z));
const Y = 1.86;

function stand(o, x = .52) {
  const m = std('#e6e8ef', { roughness: .35, clearcoat: .5 });
  o.add(mesh(new THREE.CylinderGeometry(.62, .66, .09, 72), m, x, .045, 0), mesh(new THREE.CylinderGeometry(.045, .045, .7, 24), m, x, .4, 0));
}

function contour(f, x0, x1, y0, y1, s = .025) {
  const next = new Map(), pts = new Map(), nx = Math.round((x1 - x0) / s), ny = Math.round((y1 - y0) / s), v = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) v.push(f(x0 + i * s, y0 + j * s));
  const at = (i, j) => v[j * (nx + 1) + i];
  const edge = (i, j, k, l) => { const a = at(i, j), b = at(k, l), t = a / (a - b), id = `${Math.min(i, k)},${Math.min(j, l)},${i === k ? 'v' : 'h'}`; pts.set(id, new THREE.Vector2(x0 + (i + (k - i) * t) * s, y0 + (j + (l - j) * t) * s)); return id; };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]], ins = c.map((p) => at(...p) < 0); let from, to;
    for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; if (ins[k] && !ins[n]) from = edge(...c[k], ...c[n]); if (!ins[k] && ins[n]) to = edge(...c[k], ...c[n]); }
    if (from && to) next.set(from, to);
  }
  let best = [];
  while (next.size) { const loop = [], a = next.keys().next().value; let k = a; while (next.has(k)) { loop.push(pts.get(k)); const n = next.get(k); next.delete(k); k = n; } if (loop.length > best.length) best = loop; }
  return THREE.ShapeUtils.isClockWise(best) ? best.reverse() : best;
}

const logoTile = (img) => { const m = chip(img, '#ffffff'); m.transparent = true; m.alphaMap = TILE; return m; };
const TILE = texture(128, 128, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, 128, 128); g.fillStyle = '#fff'; g.beginPath(); g.roundRect(2, 2, 124, 124, 34); g.fill(); }, false);

/** One slab per app, cut through the brain like a scan. The one being read slides up. */
export function slices(logos) {
  const o = new THREE.Group(), body = new THREE.Group(), N = APPS.length, T = .15, STEP = .195, slabs = []; o.add(body); body.position.y = Y; stand(o);
  const order = ['jira', 'gmail', 'memory', 'github', 'slack', 'hubspot', 'confluence', 'fireflies', 'google_drive', 'linear'];
  order.forEach((a, i) => {
    const z = (N / 2 - .5 - i) * STEP, zz = z * .86, ph = i * .37, W = 6.5, bump = (x, y) => .085 * (1 - Math.sqrt(Math.abs(Math.sin(Math.atan2(y - .05, x) * W + ph))));
    const f = (x, y) => Math.min(cerebrum(x, y, zz) + bump(x, y), cerebellum(x, y, zz) + .02 * Math.abs(Math.sin((y + .5) * 16)), stem(x, y, zz));
    const s = new THREE.Shape(contour(f, -1.8, 1.8, -1.6, 1.5)), m = std(COLOR[a], { roughness: .42, clearcoat: .35, clearcoatRoughness: .3 }), g = new THREE.Group();
    g.add(mesh(toCreasedNormals(new THREE.ExtrudeGeometry(s, { depth: T - .06, bevelSize: .028, bevelThickness: .03, bevelSegments: 4, curveSegments: 1 }), .7), m, 0, 0, -T / 2));
    const line = std(new THREE.Color(COLOR[a]).multiplyScalar(.52), { roughness: .7 });
    const groove = (pts) => { const t = mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, .022, 8), line, 0, 0, T / 2 - .028); t.scale.z = .25; t.castShadow = false; g.add(t); };
    // Every notch in the outline carries on inward as a fold.
    for (let k = -9; k < 9; k++) {
      const th = (k * Math.PI - ph) / W; if (th < -.55 && th > -2.75 || th > Math.PI || th < -Math.PI) continue;
      let R = 0; while (R < 2 && f(Math.cos(th) * R, .05 + Math.sin(th) * R) < 0) R += .02;
      const len = (k & 1 ? .34 : .62) * Math.min(1, R), side = k & 2 ? 1 : -1; if (R < .4) continue;
      groove(Array.from({ length: 7 }, (_, n) => { const u = n / 6, q = R + .01 - len * u, w = side * .085 * Math.sin(u * 5.2); return new THREE.Vector3(Math.cos(th) * q - Math.sin(th) * w, .05 + Math.sin(th) * q + Math.cos(th) * w, 0); }));
    }
    if (Math.abs(zz) > .3) groove([[-.95, -.2], [-.55, -.1], [-.1, -.08], [.3, .04], [.55, .02]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
    let top = 0; while (f(-.05, top) < 0) top += .02;
    const tag = mesh(new THREE.PlaneGeometry(.3, .3), logoTile(logos[a]), -.05, top - .3, T / 2 + .004); tag.castShadow = false; g.add(tag);
    g.position.z = z; body.add(g); slabs.push({ a, g, z, v: 0, s: 0 });
  });
  return { o, yaw: -.52, foot: [1.25, 1.2, .25, .46], tick({ t, dt, active, busy }) {
    const k = slabs.findIndex((s) => active.has(s.a));
    slabs.forEach((s, i) => {
      const wave = busy && k < 0 ? Math.max(0, Math.sin(t * 5 - i * .7)) * .16 : 0;
      s.v = ease(s.v, i === k ? .62 : wave, dt, 6); s.s = ease(s.s, k < 0 || i === k ? 0 : Math.sign(k - i) * .07, dt, 6);
      s.g.position.y = s.v; s.g.position.z = s.z + s.s;
    });
  } };
}

/** The brain in chunky blocks, one patch per app. The patch being read pushes out. */
export function blocks(logos) {
  const o = new THREE.Group(), body = new THREE.Group(), S = .235, cubes = []; o.add(body); body.position.y = Y; stand(o);
  const SEED = { gmail: [-1.2, .1], linear: [-.75, .8], slack: [-.45, .2], github: [.1, .95], jira: [.3, .3], confluence: [.85, .75], google_drive: [1.2, .15], fireflies: [.2, -.35], hubspot: [-.75, -.4], memory: [1.05, -.65] };
  const inside = (i, j, k) => { const x = i * S, y = j * S, z = (k + .5) * S; return brain(x, y, z) < .02 || (Math.abs(k + .5) < 1 && y < -.4 && y > -1.1 && Math.abs(x - .52) < .27); };
  for (let i = -9; i <= 9; i++) for (let j = -8; j <= 8; j++) for (let k = -7; k <= 6; k++) {
    if (!inside(i, j, k)) continue; const n = new THREE.Vector3(); let open = 0;
    for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) if (!inside(i + a, j + b, k + c)) { n.add(new THREE.Vector3(a, b, c)); open++; }
    const p = new THREE.Vector3(i * S, j * S, (k + .5) * S); let app = 'memory', d = 9;
    if (cerebellum(p.x, p.y, p.z) > .03) for (const a in SEED) if (a !== 'memory') { const q = Math.hypot(p.x - SEED[a][0], p.y - SEED[a][1]); if (q < d) { d = q; app = a; } }
    cubes.push({ p, n: p.clone().multiply(new THREE.Vector3(.6, .8, 1)).normalize(), app, open, front: !inside(i, j, k + 1) && k >= 0, r: Math.random() });
  }
  const im = new THREE.InstancedMesh(new RoundedBoxGeometry(S * .94, S * .94, S * .94, 3, .045), std('#fff', { roughness: .4, clearcoat: .4, clearcoatRoughness: .3 }), cubes.length); im.castShadow = im.receiveShadow = true; im.frustumCulled = false; body.add(im);
  const c = new THREE.Color(), tags = [];
  cubes.forEach((q, i) => { c.set(COLOR[q.app]).offsetHSL(0, 0, q.open ? (q.r - .5) * .05 : -.16); im.setColorAt(i, c); });
  for (const a of APPS) { const q = cubes.filter((q) => q.app === a && q.front).sort((m, n) => Math.hypot(m.p.x - SEED[a][0], m.p.y - SEED[a][1]) - Math.hypot(n.p.x - SEED[a][0], n.p.y - SEED[a][1]))[0]; if (q) { const m = chip(logos[a], '#ffffff'), t = mesh(new THREE.PlaneGeometry(S * .8, S * .8), m); t.castShadow = false; body.add(t); tags.push([q, t]); } }
  const v = Object.fromEntries(APPS.map((a) => [a, 0])), M = new THREE.Matrix4();
  return { o, yaw: -.5, foot: [1.25, 1.2, .25, .46], tick({ t, dt, active, busy }) {
    for (const a in v) v[a] = ease(v[a], active.has(a) ? 1 : 0, dt, 6);
    cubes.forEach((q, i) => { const w = !q.open ? 0 : busy && !active.size ? Math.max(0, Math.sin(t * 5 - q.p.x * 2.4)) * .1 : 0, e = q.open ? v[q.app] * (.2 + q.r * .12) + w : 0; q.x = q.p.x + q.n.x * e; q.y = q.p.y + q.n.y * e; q.z = q.p.z + q.n.z * e; im.setMatrixAt(i, M.makeTranslation(q.x, q.y, q.z)); });
    for (const [q, m] of tags) m.position.set(q.x, q.y, q.z + S * .47 + .003); im.instanceMatrix.needsUpdate = true;
  } };
}

/** A cast glass brain with one coloured light per app inside. */
export function glass(logos) {
  const o = new THREE.Group(), body = new THREE.Group(), rnd = (() => { let s = 7; return { random: () => (s = (s * 16807) % 2147483647) / 2147483647 }; })(), nz = new SimplexNoise(rnd); o.add(body); body.position.y = Y; stand(o);
  const F = (x, y, z) => {
    const u = .28 * nz.noise3d(x * 1.3, y * 1.3, z * 1.3), n = nz.noise3d(x * 1.75 + u, y * 1.75 - u, z * 1.75 + u + (z > 0 ? 4 : 0)), g = Math.max(0, 1 - Math.abs(n) / .3);
    return Math.min(cerebrum(x, y, z) + .1 * g * g * (3 - 2 * g) + (y > -.2 ? .16 * Math.exp(-((z /   .1) ** 2)) : 0), cerebellum(x, y, z) + .02 * Math.sin(y * 34), stem(x, y, z));
  };
  let geo = new THREE.IcosahedronGeometry(1, 100); const P = geo.attributes.position, d = new THREE.Vector3();
  const seen = new Map();
  for (let i = 0; i < P.count; i++) {
    d.fromBufferAttribute(P, i).normalize(); const key = `${d.x.toFixed(4)},${d.y.toFixed(4)},${d.z.toFixed(4)}`; let r = seen.get(key);
    if (r === undefined) { r = 1.9; for (let k = 0; k < 48; k++) { const e = F(d.x * r, d.y * r, d.z * r); if (e < .002) break; r -= e * .6; } seen.set(key, r); }
    P.setXYZ(i, d.x * r, d.y * r, d.z * r);
  }
  // Average normals across the triangles that share a point.
  geo.computeVertexNormals(); const N = geo.attributes.normal, sum = new Map(), key = (i) => `${P.getX(i).toFixed(3)},${P.getY(i).toFixed(3)},${P.getZ(i).toFixed(3)}`;
  for (let i = 0; i < P.count; i++) { const k = key(i), s = sum.get(k) ?? sum.set(k, new THREE.Vector3()).get(k); s.x += N.getX(i); s.y += N.getY(i); s.z += N.getZ(i); }
  for (let i = 0; i < P.count; i++) { const s = d.copy(sum.get(key(i))).normalize(); N.setXYZ(i, s.x, s.y, s.z); }
  const m = new THREE.MeshPhysicalMaterial({ color: '#cfdcff', roughness: .3, transmission: .82, thickness: .35, ior: 1.25, attenuationColor: '#9db4ff', attenuationDistance: 1.6, clearcoat: 1, clearcoatRoughness: .08, envMapIntensity: 1.5 });
  const shell = mesh(geo, m); shell.receiveShadow = false; body.add(shell);
  const AT = { gmail: [-1.0, .1, .3], linear: [-.65, .6, .1], slack: [-.42, .12, .5], github: [.08, .7, .1], jira: [.28, .2, .5], confluence: [.7, .55, .2], google_drive: [1.0, .1, .2], fireflies: [.1, -.3, .5], hubspot: [-.6, -.32, .5], memory: [1.0, -.55, .3] }, orbs = {};
  for (const a in AT) { const q = std(COLOR[a], { roughness: .35, emissive: COLOR[a], emissiveIntensity: .25 }), b = mesh(new THREE.SphereGeometry(.23, 32, 24), q, ...AT[a]); b.castShadow = false; body.add(b); orbs[a] = { b, q, v: 0, at: AT[a] }; }
  return { o, yaw: -.42, foot: [1.25, 1.2, .25, .46], tick({ t, dt, active, busy }) {
    let i = 0; for (const a in orbs) { const s = orbs[a], w = busy && !active.size ? Math.max(0, Math.sin(t * 5 - s.at[0] * 2.4)) * .5 : 0; s.v = ease(s.v, active.has(a) ? 1 : w, dt, 6); s.b.scale.setScalar(1 + s.v * .75); s.q.emissiveIntensity = .25 + s.v * .9; s.b.position.y = s.at[1] + Math.sin(t * .8 + i++) * .03; }
  } };
}
