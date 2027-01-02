import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const COLOR = { slack: '#7a45e0', linear: '#b4c92a', gmail: '#f0452f', hubspot: '#ff8a35', github: '#12a7a2', jira: '#2b5cf0', fireflies: '#ef5da8', confluence: '#4db4ee', google_drive: '#1f9d5c', memory: '#ffc02e' };
const APPS = ['slack', 'jira', 'gmail', 'github', 'memory', 'fireflies', 'confluence', 'hubspot', 'google_drive', 'linear'];
const INK = '#13151b', CREAM = '#f6efe0';

function texture(w, h, draw, color = true) {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }); draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.anisotropy = 8; if (color) t.colorSpace = THREE.SRGBColorSpace; return t;
}
const image = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
const std = (color, o = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: .6, ...o });
const metal = () => std('#d9dbe0', { metalness: 1, roughness: .22 });
const mesh = (g, m, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; return o; };
const box = (w, h, d, r, m, x, y, z) => mesh(new RoundedBoxGeometry(w, h, d, 4, r), m, x, y, z);
const weave = () => { const t = texture(256, 256, (g) => { for (let y = 0; y < 256; y += 4) for (let x = 0; x < 256; x += 4) { const v = ((x + y) / 4) % 2 ? 150 : 95; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, y, 4, 4); } }, false); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2.2, 2.2); return t; };
const ease = (a, b, dt, k = 7) => a + (b - a) * (1 - Math.exp(-k * dt));

function roundRect(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); }
const plate = (w, h) => new THREE.MeshPhysicalMaterial({ roughness: .8, map: texture(1024, Math.round(1024 * h / w), (g, W, H) => {
  g.fillStyle = CREAM; g.fillRect(0, 0, W, H); g.fillStyle = INK; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = `600 ${W * .19}px "Funnel Display"`; g.letterSpacing = `${-W * .006}px`; g.fillText('orgbrain', W / 2, H / 2);
}) });
const chip = (img, color) => new THREE.MeshPhysicalMaterial({ roughness: .55, map: texture(256, 256, (g) => {
  g.fillStyle = color; g.fillRect(0, 0, 256, 256); g.fillStyle = '#fff'; roundRect(g, 38, 38, 180, 180, 46);
  if (img) g.drawImage(img, 70, 70, 116, 116); else { g.fillStyle = INK; g.beginPath(); g.moveTo(92, 72); g.lineTo(164, 72); g.lineTo(164, 186); g.lineTo(128, 158); g.lineTo(92, 186); g.fill(); }
}) });

function binder(logos) {
  const o = new THREE.Group(), W = .8, D = 1.72, H = 2.55, t = .09, r = .17, s = new THREE.Shape();
  s.moveTo(-W, D); s.lineTo(-W, r); s.absarc(-W + r, r, r, Math.PI, Math.PI * 1.5); s.lineTo(W - r, 0); s.absarc(W - r, r, r, -Math.PI / 2, 0); s.lineTo(W, D); s.lineTo(W - t, D); s.lineTo(W - t, t); s.lineTo(-W + t, t); s.lineTo(-W + t, D); s.closePath();
  const cover = new THREE.ExtrudeGeometry(s, { depth: H, bevelSize: .025, bevelThickness: .025, bevelSegments: 4, curveSegments: 16 }).rotateX(-Math.PI / 2);
  o.add(mesh(cover, std('#ea3f2a', { roughness: .62, bumpMap: weave(), bumpScale: .15, sheen: .3 }), 0, .025, 0));
  const paper = std(CREAM, { roughness: .9 });
  for (let i = 0; i < 38; i++) o.add(mesh(new THREE.BoxGeometry(.028, 2.33 + (i * 7 % 5) * .008  , 1.5), paper, -.68 + i * .0365, 1.24, -.92 - (i * 3 % 4) * .008));
  const tabs = {};
  APPS.forEach((a, i) => {
    const back = i > 4, g = new THREE.Group(), up = back ? .62 : .3, m = std(COLOR[a], { roughness: .5 });
    g.add(box(.04, 1.95, 1.48, .015, m, 0, 1.08, -.92), box(.05, 1.1, .42, .024, m, 0, 0, 0));
    const tab = g.children[1], z = -.36 - (i % 5) * .27 - (back ? .1 : 0); tab.position.set(0, 2.55 + up - .55, z);
    const f = mesh(new THREE.PlaneGeometry(.3, .3), chip(logos[a], COLOR[a]), .0262, 2.55 + up - .165, z); f.rotation.y = Math.PI / 2; g.add(f);
    g.position.x = .6 - i * .128; o.add(g); tabs[a] = { g, v: 0 };
  });
  const hole = mesh(new THREE.CircleGeometry(.445, 48), std('#fffaf0', { roughness: .35, clearcoat: 1 }), 0, 1.72, .029);
  const pupil = mesh(new THREE.SphereGeometry(.24, 32, 24), std(INK, { roughness: .12, clearcoat: 1 }), 0, 1.72, .03); pupil.scale.z = .28;
  const glint = mesh(new THREE.CircleGeometry(.05, 24), new THREE.MeshBasicMaterial({ color: '#fff' }), 0, 0, .3); pupil.add(glint); glint.position.set(-.08, .1, .26); glint.castShadow = false;
  const lid = mesh(new THREE.CircleGeometry(.45, 48), std('#c93220', { roughness: .7 }), 0, 1.72, .1); lid.visible = false;
  o.add(hole, pupil, lid, mesh(new THREE.TorusGeometry(.465, .048, 20, 64), metal(), 0, 1.72, .045));
  o.add(box(1.18, .5, .03, .014, metal(), 0, .72, .03), mesh(new THREE.PlaneGeometry(1.1, .42), plate(1.1, .42), 0, .72, .047));
  o.position.set(-.25, 0, .55);
  return { o, yaw: -.52, foot: [1.5, 2.5, -.4], tick({ t, dt, active, look }) {
    for (const a in tabs) { const b = tabs[a]; b.v = ease(b.v, active.has(a) ? 1 : 0, dt); b.g.position.y = b.v * .42; }
    pupil.position.x = ease(pupil.position.x, look.x * .13, dt); pupil.position.y = ease(pupil.position.y, 1.72 + look.y * .12, dt); lid.visible = t % 5 < .11;
  } };
}

function ball() {
  const o = new THREE.Group(), wool = new THREE.Group(), R = 1.2, braid = texture(64, 64, (g) => {
    g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 64); g.strokeStyle = 'rgba(10,10,30,.42)'; g.lineWidth = 5;
    for (let x = -64; x < 128; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 32, 32); g.lineTo(x, 64); g.stroke(); }
  });
  braid.wrapS = braid.wrapT = THREE.RepeatWrapping; braid.repeat.set(52, 2);
  const mats = {}; for (const a of APPS) mats[a] = std(COLOR[a], { roughness: .8, map: braid, sheen: .4 });
  wool.add(mesh(new THREE.SphereGeometry(R - .02, 48, 32), std('#2a2350', { roughness: 1 })));
  const order = [...APPS, ...APPS];
  order.forEach((a, i) => {
    const y = 1 - (i * 2 + 1) / order.length, ang = i * 2.39996, q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(Math.cos(ang) * Math.sqrt(1 - y * y), y, Math.sin(ang) * Math.sqrt(1 - y * y)));
    const L = R - .1 + i * .014, g = new THREE.Group(); g.quaternion.copy(q);
    for (let k = -2; k <= 2; k++) { const d = k * .128, m = mesh(new THREE.TorusGeometry(Math.sqrt(L * L - d * d), .068, 12, 120), mats[a], 0, 0, d); g.add(m); }
    wool.add(g);
  });
  const cy = R + .22, face = new THREE.Group(); o.add(wool, face); wool.position.y = face.position.y = cy;
  for (const s of [-1, 1]) {
    const e = mesh(new THREE.SphereGeometry(.25, 48, 24), std('#fffdf7', { roughness: .15, clearcoat: 1 })); e.scale.set(1, 1.35, .5);
    const v = new THREE.Vector3(s * .33, .12, 1).normalize(); e.position.copy(v).multiplyScalar(R + .17); e.lookAt(v.multiplyScalar(5)); face.add(e);
    const p = mesh(new THREE.SphereGeometry(.155, 32, 24), std(INK, { roughness: .1, clearcoat: 1 }), 0, 0, .19); p.scale.set(1, 1, .5); e.add(p); e.userData.p = p;
  }
  const tail = new THREE.CatmullRomCurve3([[-.1, .5, .95], [.35, .13, 1.0], [.9, .07, .8], [1.4, .07, .62], [1.66, .02, .7], [1.74, -.14, .76], [1.75, -.42, .78]].map((p) => new THREE.Vector3(...p)));
  const tb = braid.clone(); tb.repeat.set(20, 2); const tm = std(COLOR.jira, { roughness: .8, map: tb }); o.add(mesh(new THREE.TubeGeometry(tail, 90, .068, 12), tm));
  const plug = mesh(new THREE.SphereGeometry(.13, 24, 18), std('#fffdf7', { roughness: .3 }), 1.75, -.47, .78); o.add(plug);
  const c = new THREE.Color(COLOR.jira);
  return { o, yaw: 0, foot: [2.3, 1.7, 0], tick({ dt, active, look, busy }) {
    const [a] = active; if (a) c.set(COLOR[a]); tm.color.lerp(c, 1 - Math.exp(-6 * dt)); tb.offset.x -= dt * (busy ? 1.6 : 0);
    wool.rotation.y += dt * (busy ? 1.5 : .12); wool.rotation.x += dt * (busy ? .6 : .04);
    face.rotation.y = ease(face.rotation.y, -.08 + look.x * .3, dt); face.rotation.x = ease(face.rotation.x, -look.y * .25, dt);
    for (const e of face.children) { e.userData.p.position.x = ease(e.userData.p.position.x, look.x * .07, dt); e.userData.p.position.y = ease(e.userData.p.position.y, look.y * .08, dt); }
  } };
}

function drawer(logos) {
  const o = new THREE.Group(), W = 2.3, H = 1.75, D = 1.9, lacquer = std('#ffc20a', { roughness: .45, clearcoat: .35, clearcoatRoughness: .3, envMapIntensity: .55 });
  const rr = (P, w, h, r) => { const x = -w / 2, y = -h / 2; P.moveTo(x + r, y); P.lineTo(x + w - r, y); P.absarc(x + w - r, y + r, r, -Math.PI / 2, 0); P.lineTo(x + w, y + h - r); P.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2); P.lineTo(x + r, y + h); P.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI); P.lineTo(x, y + r); P.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5); return P; };
  const s = rr(new THREE.Shape(), W, H, .24); s.holes.push(rr(new THREE.Path(), W - .2, H - .2, .15));
  const cy = H / 2 + .2; o.add(mesh(new THREE.ExtrudeGeometry(s, { depth: D, bevelSize: .025, bevelThickness: .025, curveSegments: 16 }), lacquer, 0, cy, -D), box(W - .1, H - .1, .08, .03, lacquer, 0, cy, -D + .04));
  for (const x of [-.85, .85]) for (const z of [-.25, -1.65]) o.add(mesh(new THREE.CylinderGeometry(.1, .075, .2, 24), std(INK), x, .1, z));
  const d = new THREE.Group(); o.add(d); const w = W - .24, h = H - .24;
  d.add(box(w, h, .12, .055, lacquer, 0, cy, .02), box(w - .1, .05, 1.7, .02, std('#f0ae00'), 0, cy - h / 2 + .06, -.85));
  for (const x of [-1, 1]) d.add(box(.05, .8, 1.7, .02, std('#f0ae00'), x * (w / 2 - .07), cy - h / 2 + .45, -.85));
  for (const x of [-.46, .46]) { const k = mesh(new THREE.SphereGeometry(.17, 32, 24), std(INK, { roughness: .12, clearcoat: 1 }), x, cy + .26, .14); k.scale.z = .7; const g = mesh(new THREE.SphereGeometry(.04, 12, 12), new THREE.MeshBasicMaterial({ color: '#fff' }), -.06, .07, .13); k.add(g); d.add(k); }
  d.add(box(.94, .44, .04, .018, metal(), 0, cy - .32, .095), mesh(new THREE.PlaneGeometry(.84, .34), plate(.84, .34), 0, cy - .32, .117));
  const paper = std(CREAM, { roughness: .9 }), cards = {};
  APPS.forEach((a, i) => {
    const g = new THREE.Group(), m = std(COLOR[a], { roughness: .5 }), z = -.17 - i * .15, x = [-.68, .02, .7, -.34, .36][i % 5]; g.position.z = z; g.rotation.x = -.06; d.add(g);
    g.add(box(w - .22, 1.02, .025, .012, m, 0, cy - .15, 0), box(.5, .5, .03, .014, m, x, cy + .46, 0), mesh(new THREE.PlaneGeometry(.34, .34), chip(logos[a], COLOR[a]), x, cy + .5, .0165));
    for (let k = 1; k < 4; k++) d.add(mesh(new THREE.BoxGeometry(w - .24, .98 + k * .01, .02), paper, 0, cy - .17, z - k * .035));
    cards[a] = { g, v: 0 };
  });
  let open = .6; o.position.set(.15, 0, .2);
  return { o, yaw: -.55, foot: [2.7, 2.6, .1], tick({ dt, active, busy }) {
    open = ease(open, active.size || busy ? 1.5 : .75, dt, 4); d.position.z = open;
    for (const a in cards) { const b = cards[a], can = open + b.g.position.z > .02; b.v = ease(b.v, active.has(a) && can ? 1 : 0, dt); b.g.position.y = b.v * .5; b.g.children[1].visible = b.g.children[2].visible = true; }
  } };
}

export { APPS, THREE, RoundedBoxGeometry, texture, std, metal, mesh, chip, ease };

export async function mount(canvas, builders = { binder, ball, drawer }) {
  await document.fonts.load('600 40px "Funnel Display"');
  const logos = Object.fromEntries(await Promise.all(APPS.map(async (a) => [a, a === 'memory' ? null : await image(new URL(`apps/${a}.svg`, import.meta.url))])));
  const gl = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); gl.setPixelRatio(2); gl.shadowMap.enabled = true; gl.shadowMap.type = THREE.PCFSoftShadowMap; gl.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene(); scene.environment = new THREE.PMREMGenerator(gl).fromScene(new RoomEnvironment(), .04).texture; scene.environmentIntensity = .75;
  const key = new THREE.DirectionalLight('#fff', 1.9); key.position.set(-4, 7, 6); key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 5; key.shadow.normalBias = .02; Object.assign(key.shadow.camera, { left: -3.5, right: 3.5, top: 4, bottom: -3 }); scene.add(key);
  const objects = Object.fromEntries(Object.entries(builders).map(([k, f]) => [k, f(logos)]));
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: texture(256, 256, (g) => { const r = g.createRadialGradient(128, 128, 0, 128, 128, 128); for (let i = 0; i <= 10; i++) r.addColorStop(i / 10, `rgba(12,14,24,${.5 * (1 - i / 10) ** 1.6})`); g.fillStyle = r; g.fillRect(0, 0, 256, 256); }) }));
  blob.rotation.x = -Math.PI / 2; scene.add(blob);
  const cam = new THREE.PerspectiveCamera(20, 1, .1, 60), PITCH = .25, DIST = 13;
  function size() {
    const w = canvas.clientWidth, h = canvas.clientHeight, small = innerWidth <= 960, S = small ? Math.min(100, w / 4) : 126, base = small ? 80 : 128;
    gl.setSize(w, h, false); cam.aspect = w / h; cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(h / 2 / S / DIST));
    const y = (h / 2 - base) / S / Math.cos(PITCH); cam.position.set(0, y + DIST * Math.sin(PITCH), DIST * Math.cos(PITCH)); cam.lookAt(0, y, 0); cam.updateProjectionMatrix();
  }
  new ResizeObserver(size).observe(canvas); size();
  for (const k in objects) { const p = new THREE.Group(); p.add(objects[k].o); scene.add(p); objects[k].p = p; }
  let now, active = new Set(), busy = false, last = performance.now(), pop = 1; const aim = { x: -.6, y: -.2 }, look = { x: -.6, y: -.2 };
  addEventListener('pointermove', (e) => { const r = canvas.getBoundingClientRect(), c = (v) => Math.max(-1, Math.min(1, v)); aim.x = c((e.clientX - r.left - r.width / 2) / 500); aim.y = c(-(e.clientY - r.top - r.height / 2) / 400); });
  gl.setAnimationLoop((ms) => {
    const dt = Math.min(.05, (ms - last) / 1000); last = ms; if (!now || scrollY > 900) return;
    look.x = ease(look.x, aim.x, dt, 5); look.y = ease(look.y, aim.y, dt, 5); pop = ease(pop, 1, dt, 9);
    now.p.rotation.y = now.yaw + look.x * .16; now.p.scale.set(2 - pop, pop, 2 - pop);
    now.tick({ t: ms / 1000, dt, active, look, busy }); gl.render(scene, cam);
  });
  return {
    show(k) { now = objects[k]; for (const j in objects) objects[j].p.visible = j === k; blob.scale.set(now.foot[0] * 2, now.foot[1] * 1.7, 1); blob.position.set(now.foot[3] ?? 0, -.01, now.foot[2]); pop = .82; },
    active(list) { active = new Set(list); }, busy(b) { busy = b; },
  };
}
