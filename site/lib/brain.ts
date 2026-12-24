// The orgbrain object, engraved: twelve lines per app run around a folded surface, thicker in the folds. One WebGL context
// draws every brain on the page, and each canvas gets a copy, because browsers cap how many WebGL contexts a page can hold.
import * as THREE from "three"

import { ANGLES, BOTTOM, LINES, LOOK, REACH, TOP } from "~/lib/brain-data"
import { APP_IDS, COLOR, type AppId } from "~/lib/colors"
import { calm } from "~/lib/motion"

export type BrainOptions = {
  /** Width of the brain in px. */
  size?: (w: number, h: number) => number
  /** Centre of the brain, 0 to 1 across the canvas. */
  at?: (w: number, h: number) => [x: number, y: number]
  yaw?: number
  pitch?: number
  sway?: number
  /** How much colour an unlit app keeps. */
  floor?: number
  /** One element per app, in APP_IDS order. Its lines start there, run into the brain and leave as one stream on the right. */
  from?: HTMLElement[]
}

type Vec3 = [x: number, y: number, z: number]
/** `at` is how far along its way through the brain each point is: -2 to 0 coming in, 0 to 1 around it, 1 to 3 going out. */
type Line = { app: number; points: Vec3[]; width: number[]; ink: number[]; at: number[] }

const PER_APP = LINES / APP_IDS.length
/** Width of the brain in its own units. */
const SPAN = 3.1
const THREAD = 40
const OFF = -9
const END = 3.3

const VERTEX = `attribute vec3 next; attribute vec4 look; attribute float app; uniform float px;
varying float vInk, vAt, vApp;
void main() {
  vec4 p = modelViewMatrix * vec4(position, 1.), q = modelViewMatrix * vec4(next, 1.);
  vec2 d = q.xy - p.xy;
  d = length(d) > 1e-6 ? normalize(d) : vec2(1., 0.);
  p.xy += vec2(-d.y, d.x) * look.x * look.y * .5 * px;
  vInk = look.z; vAt = look.w; vApp = app;
  gl_Position = projectionMatrix * p;
}`
const FRAGMENT = `uniform vec3 colors[10]; uniform float lit[10], head[10]; uniform vec3 quiet, spark;
varying float vInk, vAt, vApp;
void main() {
  vec3 color = colors[0]; float on = lit[0], at = head[0];
  for (int i = 1; i < 10; i++) if (i == int(vApp + .5)) { color = colors[i]; on = lit[i]; at = head[i]; }
  color = mix(quiet, color * (1. - .5 * vInk), on);
  float behind = at - vAt;
  color = mix(color, spark, smoothstep(.34, 0., behind) * step(0., behind) * .8);
  gl_FragColor = vec4(color, 1.);
  #include <colorspace_fragment>
}`

const bytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

function rings(): Line[] {
  const reach = new Uint16Array(bytes(REACH).buffer)
  const look = bytes(LOOK)
  return Array.from({ length: LINES }, (_, line) => {
    const y = TOP + ((BOTTOM - TOP) * (line + 0.5)) / LINES
    const cx = y < -0.72 ? 0.8 : 0.1
    const ring: Line = { app: Math.floor(line / PER_APP), points: [], width: [], ink: [], at: [] }
    for (let i = 0; i <= ANGLES; i++) {
      const k = line * ANGLES + (i % ANGLES)
      const angle = Math.PI + (i / ANGLES) * Math.PI * 2
      const r = reach[k] / 20000
      ring.points.push([cx + Math.cos(angle) * r, y, Math.sin(angle) * 0.74 * r])
      ring.width.push(((look[k] >> 4) / 15) * 4.1)
      ring.ink.push((look[k] & 15) / 15)
      ring.at.push(1 - Math.abs((i / ANGLES) * 2 - 1))
    }
    return ring
  })
}

/** Flat strips that the vertex shader widens on screen, so a line keeps its width in px at any size. */
class Strips extends THREE.BufferGeometry {
  private readonly starts: number[] = []

  constructor(lines: Line[]) {
    super()
    const index: number[] = []
    let count = 0
    for (const { points } of lines) {
      this.starts.push(count)
      for (let i = 0; i < points.length - 1; i++) {
        const k = (count + i) * 2
        index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
      }
      count += points.length
    }
    for (const [name, size] of [["position", 3], ["next", 3], ["look", 4], ["app", 1]] as const)
      this.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * 2 * size), size))
    this.setIndex(index)
    lines.forEach((line, i) => {
      line.points.forEach((_, j) => {
        for (const side of [0, 1]) {
          const k = (this.starts[i] + j) * 2 + side
          this.attributes.look.setXYZW(k, side * 2 - 1, line.width[j], line.ink[j], line.at[j])
          this.attributes.app.setX(k, line.app)
        }
      })
      this.place(i, line)
    })
  }

  place(i: number, { points }: Line) {
    const { position, next } = this.attributes
    points.forEach((p, j) => {
      const last = j === points.length - 1
      const q = points[last ? j - 1 : j + 1]
      for (const side of [0, 1]) {
        const k = (this.starts[i] + j) * 2 + side
        position.setXYZ(k, ...p)
        if (last) next.setXYZ(k, 2 * p[0] - q[0], 2 * p[1] - q[1], 2 * p[2] - q[2])
        else next.setXYZ(k, ...q)
      }
    })
    position.needsUpdate = next.needsUpdate = true
  }
}

/** The surface under the lines. It draws no colour and only hides the lines behind it. */
function solid(lines: Line[]) {
  const index: number[] = []
  for (let line = 0; line < LINES - 1; line++) {
    for (let i = 0; i < ANGLES; i++) {
      const a = line * (ANGLES + 1) + i
      const b = a + ANGLES + 1
      index.push(a, b, a + 1, a + 1, b, b + 1)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute("position", new THREE.Float32BufferAttribute(lines.flatMap((line) => line.points.flat()), 3))
  g.setIndex(index)
  return g
}

function build() {
  const gl = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" })
  gl.setClearColor(0, 0)
  gl.setPixelRatio(1)
  const lines = rings()
  return { gl, lines, strips: new Strips(lines), solid: solid(lines) }
}
let shared: ReturnType<typeof build> | undefined

const thread = (app: number, start: number): Line => ({
  app,
  points: Array.from({ length: THREAD }, (): Vec3 => [0, 0, 0]),
  width: Array(THREAD).fill(1),
  ink: Array(THREAD).fill(0),
  at: Array.from({ length: THREAD }, (_, i) => start + (i / (THREAD - 1)) * 2),
})

/** Lays a thread as an S curve that leaves and arrives level. */
function bend({ points }: Line, x0: number, y0: number, x1: number, y1: number) {
  const middle = (x0 + x1) / 2
  points.forEach((p, i) => {
    const t = i / (points.length - 1)
    const k = 1 - t
    p[0] = k * k * k * x0 + 3 * k * t * middle + t * t * t * x1
    p[1] = y0 + (y1 - y0) * t * t * (3 - 2 * t)
    p[2] = -900
  })
}

export class Brain {
  private readonly options: Required<Omit<BrainOptions, "from">> & Pick<BrainOptions, "from">
  private readonly shared: ReturnType<typeof build>
  private readonly target: CanvasRenderingContext2D
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.OrthographicCamera(0, 1, 0, -1, -2000, 2000)
  private readonly root = new THREE.Group()
  private readonly material: THREE.ShaderMaterial
  private readonly hidden = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide })
  private readonly threads?: { lines: Line[]; strips: Strips }
  private readonly lit = APP_IDS.map(() => 1)
  private readonly head = APP_IDS.map(() => OFF)
  private want = APP_IDS.map(() => 1)
  private readonly calm = calm()
  private readonly visibility: IntersectionObserver
  private readonly listeners = new AbortController()
  private time = 0
  private turn = 0
  private spin = 0
  private grab: number | null = null
  seen = true

  constructor(private readonly canvas: HTMLCanvasElement, dark: boolean, options: BrainOptions = {}) {
    this.shared = shared ??= build()
    this.options = { size: (w) => Math.min(420, w), at: () => [0.5, 0.5], yaw: -0.3, pitch: 0.32, sway: 0.1, floor: 0.18, ...options }
    this.target = canvas.getContext("2d")!
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      side: THREE.DoubleSide,
      uniforms: {
        colors: { value: APP_IDS.map((app) => new THREE.Color(COLOR[app])) },
        lit: { value: this.lit },
        head: { value: this.head },
        quiet: { value: new THREE.Color(dark ? "#3a404d" : "#c9ccd6") },
        spark: { value: new THREE.Color(dark ? "#ffffff" : "#13151b") },
        px: { value: 1 },
      },
    })
    const surface = new THREE.Mesh(this.shared.solid, this.hidden)
    surface.scale.setScalar(0.988)
    surface.renderOrder = -1
    this.root.add(surface, new THREE.Mesh(this.shared.strips, this.material))
    this.scene.add(this.root)
    if (options.from) {
      const lines = [-2, 1].flatMap((start) => this.shared.lines.map(({ app }) => thread(app, start)))
      this.threads = { lines, strips: new Strips(lines) }
      const mesh = new THREE.Mesh(this.threads.strips, this.material)
      mesh.frustumCulled = false
      this.scene.add(mesh)
    }
    this.visibility = new IntersectionObserver(([entry]) => {
      this.seen = entry.isIntersecting
    })
    this.visibility.observe(canvas)
    this.listenForDrag()
    views.add(this)
    start()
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
    this.want = APP_IDS.map((app) => (!apps || apps.includes(app) ? 1 : this.options.floor))
    if (this.calm) this.want.forEach((v, i) => (this.lit[i] = v))
  }

  /** Sends a glow along the app's lines. */
  pulse(app: AppId) {
    if (!this.calm) this.head[APP_IDS.indexOf(app)] = this.threads ? -2 : 0
  }

  destroy() {
    views.delete(this)
    this.visibility.disconnect()
    this.listeners.abort()
    this.material.dispose()
    this.hidden.dispose()
    this.threads?.strips.dispose()
  }

  draw(dt: number) {
    const { canvas, options, root, camera } = this
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (!w || !h) return
    const W = Math.round(w * sharpness)
    const H = Math.round(h * sharpness)
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W
      canvas.height = H
    }
    this.time += dt
    camera.right = w
    camera.bottom = -h
    camera.updateProjectionMatrix()

    if (this.grab === null) {
      this.turn += this.spin
      this.spin *= 0.94
      if (Math.abs(this.spin) < 0.002) this.turn *= 0.985
    }
    const [cx, cy] = options.at(w, h)
    const size = options.size(w, h)
    const sway = this.calm ? 0 : Math.sin(this.time * 0.24) * options.sway
    root.position.set(cx * w, -cy * h, 0)
    root.scale.setScalar(size / SPAN)
    root.rotation.set(options.pitch, options.yaw + sway + this.turn, 0)
    root.updateMatrixWorld()
    // Smaller brains get finer lines, or the folds fill in.
    this.material.uniforms.px.value = Math.min(1, 0.45 + size / 1050)
    if (this.threads) this.layThreads(w, cy * h)

    this.want.forEach((v, i) => {
      this.lit[i] += (v - this.lit[i]) * Math.min(1, dt * 5)
      if (this.head[i] > OFF) this.head[i] += dt * 2
      if (this.head[i] > END) this.head[i] = OFF
    })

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
  }

  /** Runs a thread from its app to the left edge of every line on the brain, and one from the right edge to the stream. */
  private layThreads(w: number, middle: number) {
    const { lines, strips } = this.threads!
    const e = this.root.matrixWorld.elements
    const box = this.canvas.getBoundingClientRect()
    const starts = this.options.from!.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.right - box.left + 12, y: -(r.top + r.height / 2 - box.top), gap: Math.min(1.6, (r.height * 0.7) / PER_APP) }
    })
    this.shared.lines.forEach(({ app, points, width }, i) => {
      let left = Infinity
      let right = -Infinity
      let enter = points[0]
      let leave = points[0]
      for (let j = 0; j < ANGLES; j += 2) {
        if (!width[j]) continue
        const [x, y, z] = points[j]
        const sx = e[0] * x + e[4] * y + e[8] * z + e[12]
        if (sx < left) [left, enter] = [sx, points[j]]
        if (sx > right) [right, leave] = [sx, points[j]]
      }
      if (left > right) return
      const height = ([x, y, z]: Vec3) => e[1] * x + e[5] * y + e[9] * z + e[13]
      const start = starts[app]
      const place = (i % PER_APP) - (PER_APP - 1) / 2
      bend(lines[i], start.x, start.y - place * start.gap, left + 1, height(enter))
      bend(lines[LINES + i], right - 1, height(leave), w + 40, -middle - (i - LINES / 2) * 0.4)
      strips.place(i, lines[i])
      strips.place(LINES + i, lines[LINES + i])
    })
  }
}

const views = new Set<Brain>()
let running = false
let last = 0
let slowFrames = 0
let sharpness = 2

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
  if (slowFrames > 40) sharpness = 1.25
  for (const view of views) if (view.seen) view.draw(Math.min(0.05, elapsed / 1000))
  requestAnimationFrame(frame)
}
