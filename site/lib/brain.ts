// The orgbrain object: one cord per company app, folded into a brain. One WebGL context draws every brain on the page,
// and each canvas gets a copy, because browsers cap how many WebGL contexts a page can hold.
import * as THREE from "three"

import { CORDS, D } from "~/lib/brain-data"
import { APP_IDS, COLOR, type AppId } from "~/lib/colors"
import { calm } from "~/lib/motion"

export type Side = "left" | "right" | "top" | "bottom"
export type Cable = { app: AppId; el: HTMLElement; side: () => Side }
export type BrainOptions = {
  /** Page elements that a cord runs to. */
  cables?: Cable[]
  /** Width of the brain in px. */
  size?: (w: number, h: number) => number
  /** Centre of the brain, 0 to 1 across the canvas. */
  at?: (w: number, h: number) => [x: number, y: number]
  yaw?: number
  pitch?: number
  sway?: number
  /** How much colour an unlit app keeps. */
  floor?: number
  /** Where the end of the stem is, in px from the left, on every frame. */
  onStem?: (x: number) => void
}

type Uniforms = Record<string, { value: number | THREE.Color | THREE.Vector3 }>
type Cord = THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>
type Part = { meshes: Cord[]; lit: number; want: number; reversed: boolean[] }
type CableMesh = Cable & { mesh: Cord; reversed: boolean[] }

const OFF = -9
const ORIGIN = new THREE.Vector3()
const SEGMENTS = 90
const uniforms = (m: Cord) => m.material.userData.uniforms as Uniforms
const ends = (m: Cord) => m.geometry.userData.ends as [THREE.Vector3, THREE.Vector3]

function decode(text: string): THREE.Vector3[] {
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  const n = new Int16Array(bytes.buffer)
  return Array.from({ length: n.length / 3 }, (_, k) => new THREE.Vector3(n[k * 3], n[k * 3 + 1], n[k * 3 + 2]).divideScalar(20000))
}

function relax(points: THREE.Vector3[]): THREE.Vector3[] {
  for (let pass = 0; pass < 4; pass++) {
    points = points.map((p, i) =>
      i && i < points.length - 1
        ? p.clone().multiplyScalar(0.5).addScaledVector(points[i - 1], 0.25).addScaledVector(points[i + 1], 0.25)
        : p,
    )
  }
  return points
}

function geometry(position: number[], normal: number[], ao: number[], uv: number[], index: number[]) {
  const g = new THREE.BufferGeometry()
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3))
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3))
  g.setAttribute("aAo", new THREE.Float32BufferAttribute(ao, 1))
  g.setAttribute("aUv", new THREE.Float32BufferAttribute(uv, 2))
  g.setIndex(index)
  return g
}

/** A tube through the points. `aAo` is how far each vertex faces away from `center`, which shades the folds. */
function tube(points: THREE.Vector3[], radius: number, { sides = 10, center = ORIGIN, taper = true } = {}) {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal")
  const n = points.length
  const P = Array.from({ length: n + 1 }, (_, i) => curve.getPoint(i / n))
  const position: number[] = [], normal: number[] = [], ao: number[] = [], uv: number[] = [], index: number[] = []
  const N = new THREE.Vector3(0, 1, 0), B = new THREE.Vector3(), T = new THREE.Vector3(), out = new THREE.Vector3()
  let length = 0
  for (let i = 0; i <= n; i++) {
    T.subVectors(P[Math.min(n, i + 1)], P[Math.max(0, i - 1)]).normalize()
    N.addScaledVector(T, -N.dot(T))
    if (N.lengthSq() < 1e-5) N.set(T.y, -T.x, 0.01)
    N.normalize()
    B.crossVectors(T, N)
    if (i) length += P[i].distanceTo(P[i - 1])
    out.subVectors(P[i], center).normalize()
    const end = Math.min(i, n - i) / 5
    const r = radius * (taper && end < 1 ? Math.sqrt(Math.max(0.0001, 1 - (1 - end) ** 2)) : 1)
    for (let j = 0; j <= sides; j++) {
      const angle = (j / sides) * Math.PI * 2
      const x = Math.cos(angle), y = Math.sin(angle)
      const nx = N.x * x + B.x * y, ny = N.y * x + B.y * y, nz = N.z * x + B.z * y
      position.push(P[i].x + nx * r, P[i].y + ny * r, P[i].z + nz * r)
      normal.push(nx, ny, nz)
      ao.push(nx * out.x + ny * out.y + nz * out.z)
      uv.push(length, j / sides)
      // Faces that point into the brain are never seen.
      if (i < n && j < sides && Math.max(ao.at(-1)!, ao.at(-2) ?? 1) > -0.45) {
        const q = i * (sides + 1) + j
        index.push(q, q + 1, q + sides + 1, q + 1, q + sides + 2, q + sides + 1)
      }
    }
  }
  const g = geometry(position, normal, ao, uv, index)
  g.userData.length = length
  g.userData.ends = [points[0].clone(), points[points.length - 1].clone()]
  return g
}

/** A flat strip of rings. The vertex shader bends it along a curve from a page element to the brain. */
function cableGeometry() {
  const position: number[] = [], ao: number[] = [], uv: number[] = [], index: number[] = []
  const sides = 12
  for (let i = 0; i <= SEGMENTS; i++) {
    for (let j = 0; j <= sides; j++) {
      position.push(0, 0, 0)
      ao.push(1)
      uv.push(i / SEGMENTS, j / sides)
      if (i < SEGMENTS && j < sides) {
        const q = i * (sides + 1) + j
        index.push(q, q + sides + 1, q + 1, q + 1, q + sides + 1, q + sides + 2)
      }
    }
  }
  return geometry(position, position, ao, uv, index)
}

type Shared = {
  gl: THREE.WebGLRenderer
  cords: Record<AppId, THREE.BufferGeometry[]>
  stem: THREE.BufferGeometry[]
  cable: THREE.BufferGeometry
}
let shared: Shared | undefined

function build(): Shared {
  const gl = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" })
  gl.toneMapping = THREE.NoToneMapping
  gl.setClearColor(0, 0)
  gl.setPixelRatio(1)
  const cords = Object.fromEntries(
    Object.entries(CORDS).map(([app, halves]) => [app, halves.map((half) => tube(relax(decode(half)), D * 0.53, { sides: 8 }))]),
  ) as Shared["cords"]
  // The cerebellum: approved memory, wound in tight layers.
  cords.memory = [1, -1].map((half) => {
    const points = Array.from({ length: 261 }, (_, i) => {
      const t = i / 260
      const f = (t * 2 - 1) * 1.42
      const a = t * Math.PI * 2 * 9
      return new THREE.Vector3(
        half * 0.27 + Math.cos(a) * 0.285 * Math.cos(f),
        -0.47 + Math.sin(f) * 0.255 - 0.05 * Math.sin(a),
        -0.66 + Math.sin(a) * 0.34 * Math.cos(f),
      )
    }).reverse()
    return tube(points, 0.034, { center: new THREE.Vector3(half * 0.27, -0.47, -0.66) })
  })
  // The stem: a strand of every cord, twisted together.
  const stem = APP_IDS.slice(0, 9).map((_, i) => {
    const points = Array.from({ length: 27 }, (_, k) => {
      const t = k / 26
      const a = (i / 9) * Math.PI * 2 + t * 2.6
      const r = 0.125 - 0.035 * t
      return new THREE.Vector3(Math.cos(a) * r, -0.18 - t * 0.92, -0.2 - t * 0.16 + Math.sin(a) * r)
    })
    return tube(points, 0.043, { center: new THREE.Vector3(0, -0.6, -0.28), taper: false })
  })
  return { gl, cords, stem, cable: cableGeometry() }
}

/** Lambert plus a braid, fold shading, a grey state (`uLit`) and a glow that travels along the cord (`uHead`). */
function cordMaterial(color: string, dark: boolean, cable = false) {
  const u: Uniforms = {
    uHead: { value: OFF },
    uLit: { value: 1 },
    uGrey: { value: new THREE.Color(dark ? "#30343c" : "#dfe1e8") },
    uA: { value: new THREE.Vector3() },
    uB: { value: new THREE.Vector3() },
    uC: { value: new THREE.Vector3() },
    uE: { value: new THREE.Vector3() },
    uR: { value: 0.04 },
    uTwist: { value: cable ? 46 : 24 },
  }
  const material = new THREE.MeshLambertMaterial({ color })
  material.userData.uniforms = u
  material.customProgramCacheKey = () => `${cable ? "cable" : "cord"}-${dark}`
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u)
    shader.vertexShader = `attribute float aAo; attribute vec2 aUv; varying float vAo; varying vec2 vU; uniform vec3 uA,uB,uC,uE; uniform float uR;
      vec3 bz(float t){float k=1.-t;return k*k*k*uA+3.*k*k*t*uB+3.*k*t*t*uC+t*t*t*uE;}
      vec3 bd(float t){float k=1.-t;return 3.*k*k*(uB-uA)+6.*k*t*(uC-uB)+3.*t*t*(uE-uC);}\n${shader.vertexShader}`
    shader.vertexShader = cable
      ? shader.vertexShader
          .replace("#include <beginnormal_vertex>", `vec3 T=normalize(bd(aUv.x)); vec3 S=normalize(cross(T,vec3(0.,.02,1.))); vec3 W=cross(S,T); float an=aUv.y*6.28318; vec3 objectNormal=cos(an)*S+sin(an)*W;`)
          .replace("#include <begin_vertex>", "vec3 transformed=bz(aUv.x)+objectNormal*uR; vAo=1.; vU=aUv;")
      : shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvAo=aAo; vU=aUv;")
    shader.fragmentShader = `varying float vAo; varying vec2 vU; uniform float uHead,uLit,uTwist; uniform vec3 uGrey;\n${shader.fragmentShader}`
      .replace("#include <color_fragment>", `vec3 base=mix(uGrey,diffuseColor.rgb,uLit);
        float su=vU.x*uTwist, wv=abs(fract(vU.y*4.)-.5)*2., ch=fract(su+wv*.55), fw=fwidth(su)*1.5;
        float gr=smoothstep(.0,.22,ch)*smoothstep(1.,.72,ch), sd=smoothstep(.0,.12,min(wv,1.-wv)+.02);
        base*=mix(1.,.70+.34*gr*mix(.8,1.,sd),clamp(1.3-fw*2.2,0.,1.));
        diffuseColor.rgb=base*mix(${dark ? ".05" : ".10"},1.,smoothstep(-.3,.85,vAo));`)
      .replace("#include <emissivemap_fragment>", `float dd=uHead-vU.x; float glow=exp(-dd*dd*${cable ? "160." : "7."})*step(-9.,uHead-.001);
        totalEmissiveRadiance+=mix(diffuse,vec3(1.),.45)*glow*${dark ? ".95" : ".8"}*smoothstep(-.35,.6,vAo);`)
  }
  return material
}

export class Brain {
  private readonly options: Required<Omit<BrainOptions, "onStem">> & Pick<BrainOptions, "onStem">
  private readonly shared: Shared
  private readonly target: CanvasRenderingContext2D
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -20, 20)
  private readonly root = new THREE.Group()
  private readonly parts = {} as Record<AppId, Part>
  private readonly stem: Cord[]
  private readonly cables: CableMesh[]
  private readonly calm = calm()
  private readonly visibility: IntersectionObserver
  private readonly listeners = new AbortController()
  private pulses: { app: AppId; t: number }[] = []
  private time = 0
  private turn = 0
  private spin = 0
  private grab: number | null = null
  seen = true

  constructor(private readonly canvas: HTMLCanvasElement, private readonly dark: boolean, options: BrainOptions = {}) {
    this.shared = shared ??= build()
    this.options = { cables: [], size: (w) => Math.min(520, w), at: () => [0.5, 0.5], yaw: -1.32, pitch: 0.16, sway: 0.22, floor: 0.2, ...options }
    this.target = canvas.getContext("2d")!
    this.scene.add(this.root)
    const key = new THREE.DirectionalLight("#fff", 2.1)
    key.position.set(-2.5, 4, 3.5)
    const rim = new THREE.DirectionalLight("#fff", dark ? 1.1 : 0.5)
    rim.position.set(3, 1, -2)
    this.scene.add(key, rim, new THREE.HemisphereLight("#fff", dark ? "#4a5270" : "#8d86a8", dark ? 1.5 : 1.9))
    const cord = (g: THREE.BufferGeometry, color: string, cable = false): Cord => new THREE.Mesh(g, cordMaterial(color, dark, cable))
    for (const app of APP_IDS) {
      const meshes = this.shared.cords[app].map((g) => cord(g, COLOR[app]))
      this.root.add(...meshes)
      this.parts[app] = { meshes, lit: 1, want: 1, reversed: [] }
    }
    const core = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 24), new THREE.MeshBasicMaterial({ color: dark ? "#0b0d11" : "#5a4a5e" }))
    core.scale.set(0.6, 0.52, 0.92)
    core.position.set(0, 0.12, -0.02)
    this.root.add(core)
    this.stem = this.shared.stem.map((g, i) => cord(g, COLOR[APP_IDS[i]]))
    this.root.add(...this.stem)
    this.cables = this.options.cables.map((cable) => {
      const mesh = cord(this.shared.cable, COLOR[cable.app], true)
      mesh.frustumCulled = false
      this.scene.add(mesh)
      const part = this.parts[cable.app]
      part.reversed = part.meshes.map((half) => {
        const [a, b] = ends(half)
        return this.towards(b, cable.side()) > this.towards(a, cable.side())
      })
      return { ...cable, mesh, reversed: part.reversed }
    })
    this.visibility = new IntersectionObserver(([entry]) => {
      this.seen = entry.isIntersecting
    })
    this.visibility.observe(canvas)
    this.listenForDrag()
    views.add(this)
    start()
  }

  /** Which end of a cord sits closer to the side its cable comes from. */
  private towards(point: THREE.Vector3, side: Side) {
    const p = point.clone().applyEuler(new THREE.Euler(this.options.pitch, this.options.yaw, 0))
    return { top: p.y, bottom: -p.y, left: -p.x, right: p.x }[side] + p.z * 0.2
  }

  private listenForDrag() {
    const { canvas } = this
    const { signal } = this.listeners
    canvas.addEventListener("pointerdown", (e) => {
      this.grab = e.clientX
      canvas.setPointerCapture(e.pointerId)
    }, { signal })
    canvas.addEventListener("pointermove", (e) => {
      if (this.grab === null) return
      this.spin = (e.clientX - this.grab) * 0.008
      this.turn += this.spin
      this.grab = e.clientX
    }, { signal })
    const release = () => {
      this.grab = null
    }
    canvas.addEventListener("pointerup", release, { signal })
    canvas.addEventListener("pointercancel", release, { signal })
  }

  /** Which apps keep their colour. Null means all of them. */
  light(apps: readonly AppId[] | null) {
    for (const app of APP_IDS) {
      const part = this.parts[app]
      part.want = !apps || apps.includes(app) ? 1 : this.options.floor
      if (this.calm) part.lit = part.want
    }
  }

  /** Sends a glow from the app's tile into its cord. */
  pulse(app: AppId) {
    if (!this.calm) this.pulses.push({ app, t: 0 })
  }

  destroy() {
    views.delete(this)
    this.visibility.disconnect()
    this.listeners.abort()
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) o.material.dispose()
    })
  }

  draw(dt: number) {
    const { canvas, options, root, camera } = this
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (!w || !h) return
    const ratio = Math.min(devicePixelRatio || 1, sharpness)
    const W = Math.round(w * ratio)
    const H = Math.round(h * ratio)
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W
      canvas.height = H
    }
    this.time += dt

    const unit = 2.16 / options.size(w, h) // world units per CSS px
    const [cx, cy] = options.at(w, h)
    camera.left = -cx * w * unit
    camera.right = (1 - cx) * w * unit
    camera.top = cy * h * unit
    camera.bottom = -(1 - cy) * h * unit
    camera.updateProjectionMatrix()

    if (this.grab === null) {
      this.turn += this.spin
      this.spin *= 0.94
      if (Math.abs(this.spin) < 0.002) this.turn *= 0.985
    }
    const sway = this.calm ? 0 : Math.sin(this.time * 0.32) * options.sway
    root.rotation.set(options.pitch, options.yaw + sway + this.turn, 0)
    root.updateMatrixWorld()

    for (const app of APP_IDS) {
      const part = this.parts[app]
      part.lit += (part.want - part.lit) * Math.min(1, dt * 5)
      for (const mesh of part.meshes) {
        uniforms(mesh).uLit.value = part.lit
        uniforms(mesh).uHead.value = OFF
      }
    }
    this.stem.forEach((mesh, i) => {
      uniforms(mesh).uLit.value = this.parts[APP_IDS[i]].lit
    })
    this.placeCables(w, h, unit, cx, cy)
    this.movePulses(dt)

    const { gl } = this.shared
    const have = gl.getSize(new THREE.Vector2())
    if (have.x < W || have.y < H) gl.setSize(Math.max(have.x, W), Math.max(have.y, H), false)
    const top = gl.getSize(have).y - H
    gl.setViewport(0, top, W, H)
    gl.setScissor(0, top, W, H)
    gl.setScissorTest(true)
    gl.clear()
    gl.render(this.scene, camera)
    this.target.clearRect(0, 0, W, H)
    this.target.drawImage(gl.domElement, 0, 0, W, H, 0, 0, W, H)
    if (options.onStem) options.onStem(new THREE.Vector3(0, -1.1, -0.36).applyMatrix4(root.matrixWorld).x / unit + cx * w)
  }

  private placeCables(w: number, h: number, unit: number, cx: number, cy: number) {
    const box = this.canvas.getBoundingClientRect()
    for (const cable of this.cables) {
      const r = cable.el.getBoundingClientRect()
      cable.mesh.visible = r.width > 0
      if (!r.width) continue
      const side = cable.side()
      const flat = side === "left" || side === "right"
      const half = this.options.yaw < 0 ? 0 : 1
      const plug = ends(this.parts[cable.app].meshes[half])[cable.reversed[half] ? 1 : 0].clone().applyMatrix4(this.root.matrixWorld)
      const out = plug.clone().setZ(0)
      if (out.lengthSq() < 0.02) out.set(side === "left" ? -1 : 1, 0, 0)
      out.normalize()
      const px = side === "left" ? r.right : side === "right" ? r.left : r.left + r.width / 2
      const py = side === "top" ? r.bottom : side === "bottom" ? r.top : r.top + r.height / 2
      const x = (px - box.left - cx * w) * unit
      const y = -(py - box.top - cy * h) * unit
      const reach = flat ? Math.abs(x - plug.x) * 0.5 * (side === "left" ? 1 : -1) : 0
      const u = uniforms(cable.mesh)
      ;(u.uA.value as THREE.Vector3).set(x, y, 0.1)
      ;(u.uB.value as THREE.Vector3).set(x + reach, y + (side === "top" ? -0.5 : side === "bottom" ? 0.5 : 0), 0.5)
      ;(u.uC.value as THREE.Vector3).copy(plug).addScaledVector(out, 0.3).setZ(plug.z + 0.55)
      ;(u.uE.value as THREE.Vector3).copy(plug)
      u.uR.value = D * 0.4
      u.uLit.value = this.parts[cable.app].lit
      u.uHead.value = OFF
    }
  }

  private movePulses(dt: number) {
    this.pulses = this.pulses.filter((pulse) => {
      pulse.t += dt
      const cable = this.cables.find((c) => c.app === pulse.app)
      const travelled = pulse.t / 0.8
      if (cable && travelled < 1.2) uniforms(cable.mesh).uHead.value = travelled
      const inside = pulse.t - (cable ? 0.7 : 0)
      const { meshes, reversed } = this.parts[pulse.app]
      if (inside > 0) {
        meshes.forEach((mesh, i) => {
          const length = mesh.geometry.userData.length as number
          const at = (inside / 1.5) * length
          uniforms(mesh).uHead.value = reversed[i] ? Math.max(-8, length - at) : at
        })
      }
      return pulse.t < 2.6
    })
  }
}

const views = new Set<Brain>()
let running = false
let last = 0
let slowFrames = 0
let sharpness = 1.5

function start() {
  if (running) return
  running = true
  requestAnimationFrame(frame)
}

function frame(now: number) {
  if (!views.size) {
    running = false
    return
  }
  const elapsed = now - last
  last = now
  // Draw fewer pixels when the GPU can't keep up.
  slowFrames = elapsed > 26 && elapsed < 400 ? slowFrames + 1 : Math.max(0, slowFrames - 1)
  if (slowFrames > 40) sharpness = 1
  for (const view of views) if (view.seen) view.draw(Math.min(0.05, elapsed / 1000))
  requestAnimationFrame(frame)
}
