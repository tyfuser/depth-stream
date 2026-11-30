import {
  BufferAttribute, BufferGeometry, Color, Line, LineBasicMaterial, LineLoop,
  LineSegments, PerspectiveCamera, Points, Scene, ShaderMaterial, Vector3, WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { cameraFrustum, cameraPath, mocapUp } from './geometry.js'

export const SLICE_THICKNESS = .16
const tone = new Float32Array(256)
for (let i = 0; i < tone.length; i++) {
  const value = i / 255
  tone[i] = value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4
}

const vertexShader = `
attribute vec3 tint;
uniform vec3 vertical;
uniform float scale;
varying float elevation;
varying vec3 pigment;
void main() {
  elevation = dot(vertical, position);
  pigment = tint;
  vec4 eye = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * eye;
  gl_PointSize = clamp(scale / max(eye.z * -1.0, 0.5), 1.0, 5.6);
}
`

const fragmentShader = `
uniform float level;
uniform float halfBand;
uniform bool section;
varying float elevation;
varying vec3 pigment;
void main() {
  float radius = length(gl_PointCoord - 0.5);
  if (radius > 0.49) discard;
  float edge = 1.0 - smoothstep(0.30, 0.49, radius);
  if (section) {
    float luma = dot(pigment, vec3(0.2126, 0.7152, 0.0722));
    bool withinBand = abs(elevation - level) <= halfBand;
    vec3 graphite = mix(vec3(0.019, 0.023, 0.022), vec3(0.29, 0.25, 0.20), luma);
    vec3 neutral = mix(graphite, pigment, 0.59);
    vec3 oxide = mix(vec3(0.27, 0.023, 0.010), vec3(0.63, 0.125, 0.046), luma);
    gl_FragColor = vec4(withinBand ? oxide : neutral, edge * (withinBand ? 0.98 : 0.84));
  } else {
    gl_FragColor = vec4(pigment, edge);
  }
  #include <colorspace_fragment>
}
`

function limits(positions, up) {
  const xs = []
  const ys = []
  const zs = []
  const offsets = []
  const step = Math.max(3, Math.ceil(positions.length / 18000 / 3) * 3)
  for (let i = 0; i < positions.length; i += step) {
    const [x, y, z] = positions.subarray(i, i + 3)
    xs.push(x)
    ys.push(y)
    zs.push(z)
    offsets.push(x * up.x + y * up.y + z * up.z)
  }
  if (!xs.length) return { center: new Vector3(0, 0, -1.5), radius: 1.2, bounds: [-1, 1] }
  for (const values of [xs, ys, zs, offsets]) values.sort((a, b) => a - b)
  const at = (array, part) => array[Math.floor((array.length - 1) * part)]
  const floor = new Vector3(...[xs, ys, zs].map(array => at(array, .025)))
  const ceiling = new Vector3(...[xs, ys, zs].map(array => at(array, .975)))
  return {
    center: floor.clone().lerp(ceiling, .5),
    radius: Math.max(.4, floor.distanceTo(ceiling) / 2),
    bounds: [at(offsets, .015), at(offsets, .985)],
  }
}

const lineGeometry = (values) => {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(values), 3))
  return geometry
}

export class ScanViewport {
  constructor(canvas, onContext, onSectionPoint) {
    this.canvas = canvas
    this.onSectionPoint = onSectionPoint
    this.gpu = new WebGLRenderer({ canvas, alpha: false, antialias: true, powerPreference: 'high-performance' })
    this.gpu.setClearColor(0xefede5)
    this.scene = new Scene()
    this.camera = new PerspectiveCamera(40, 1, .015, 100)
    this.up = new Vector3(0, 1, 0)
    this.gesture = new OrbitControls(this.camera, canvas)
    this.gesture.enableDamping = false
    this.gesture.touches.ONE = -1
    canvas.style.touchAction = 'pan-y'
    this.gesture.addEventListener('change', () => this.render())
    this.bindTouchOrbit()
    this.halfBand = SLICE_THICKNESS / 2
    this.ink = new ShaderMaterial({
      uniforms: {
        vertical: { value: this.up },
        level: { value: 0 },
        halfBand: { value: this.halfBand },
        scale: { value: 10 },
        section: { value: false },
      },
      vertexShader,
      fragmentShader,
      transparent: true,
    })
    this.seam = new LineLoop(new BufferGeometry(), new LineBasicMaterial({ color: 0x9a432e, transparent: true, opacity: .64, depthTest: false }))
    this.seam.renderOrder = 5
    this.cloud = new Points(new BufferGeometry(), this.ink)
    this.trail = new Line(new BufferGeometry(), new LineBasicMaterial({ color: 0x6a655e, transparent: true, opacity: .48 }))
    this.frustum = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0x963b25, transparent: true, opacity: .78 }))
    this.trail.visible = this.frustum.visible = false
    this.scene.add(this.cloud, this.seam, this.trail, this.frustum)
    this.setCapture(null)
    new ResizeObserver(() => this.resize()).observe(canvas)
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault()
      this.lost = true
      onContext('Graphics paused. The synchronized sensor view is still available.')
    })
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false
      onContext('')
      this.resize()
    })
    this.resize()
  }

  setCapture(metadata, worldAligned = false) {
    this.metadata = metadata
    this.up.set(...(worldAligned ? mocapUp(metadata.frames[0].pose) : [0, 1, 0])).normalize()
    this.camera.up.copy(this.up)
    this.homed = false
    this.trail.geometry.dispose()
    this.trail.geometry = lineGeometry(metadata ? cameraPath(metadata.frames).flat() : [])
    this.setCloud({ positions: new Float32Array(0), colors: new Uint8Array(0) }, true)
  }

  setCloud(result, provisional = false) {
    const colors = new Float32Array(result.colors.length)
    for (let i = 0; i < colors.length; i++) colors[i] = tone[result.colors[i]]
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(result.positions, 3))
    geometry.setAttribute('tint', new BufferAttribute(colors, 3))
    this.cloud.geometry.dispose()
    this.cloud.geometry = geometry
    if (!this.homed) {
      this.fit = limits(result.positions, this.up)
      this.homed = !provisional && result.positions.length > 0
      this.home()
    }
    this.render()
    return this.fit.bounds
  }

  showPath(visible) {
    this.trail.visible = this.frustum.visible = visible
    this.render()
  }

  atFrame(index) {
    if (!this.metadata) return
    this.frustum.geometry.dispose()
    this.frustum.geometry = lineGeometry(cameraFrustum(this.metadata, index))
    this.render()
  }

  slice(section, offset) {
    this.ink.uniforms.section.value = section
    this.ink.uniforms.level.value = offset
    this.seam.visible = section
    if (section && this.fit) {
      const { center, radius } = this.fit
      const planeCenter = center.clone().addScaledVector(this.up, offset - center.dot(this.up))
      const a = new Vector3(0, 0, 1).cross(this.up).normalize()
      if (a.lengthSq() < .01) a.set(1, 0, 0)
      const b = this.up.clone().cross(a).normalize()
      const edgeA = radius * .77
      const edgeB = radius * .63
      this.corners = [[-edgeA, -edgeB], [edgeA, -edgeB], [edgeA, edgeB], [-edgeA, edgeB]]
        .map(([x,y]) => planeCenter.clone().addScaledVector(a, x).addScaledVector(b, y))
      this.seam.geometry.dispose()
      this.seam.geometry = lineGeometry(this.corners.flatMap(corner => corner.toArray()))
    }
    this.render()
  }

  home() {
    const { center, radius } = this.fit
    this.gesture.target.copy(center)
    const direction = center.clone().negate().projectOnPlane(this.up)
    if (direction.lengthSq() < .1) direction.set(1, 0, 1).projectOnPlane(this.up)
    direction.normalize().applyAxisAngle(this.up, -.28).multiplyScalar(.96).addScaledVector(this.up, .43).normalize()
    const fitAxis = Math.min(1, this.camera.aspect)
    this.camera.position.copy(center).addScaledVector(direction, radius * (this.camera.aspect < 1.45 ? 2.63 : 2.05) / fitAxis)
    this.gesture.minDistance = radius * .34
    this.gesture.maxDistance = radius * 9
    this.gesture.update()
    this.render()
  }

  zoom(direction) {
    const shift = this.camera.position.clone().sub(this.gesture.target)
    const distance = Math.min(this.gesture.maxDistance, Math.max(this.gesture.minDistance, shift.length() * direction))
    this.camera.position.copy(this.gesture.target).add(shift.setLength(distance))
    this.gesture.update()
    this.render()
  }

  orbit(yaw, pitch) {
    const shift = this.camera.position.clone().sub(this.gesture.target)
    const side = shift.clone().cross(this.up).normalize()
    const candidate = shift.clone().applyAxisAngle(side, pitch)
    if (Math.abs(candidate.clone().normalize().dot(this.up)) < .98) shift.copy(candidate)
    shift.applyAxisAngle(this.up, yaw)
    this.camera.position.copy(this.gesture.target).add(shift)
    this.gesture.update()
  }

  bindTouchOrbit() {
    let touch = null
    const canvas = this.canvas
    canvas.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch') return
      if (!event.isPrimary) {
        touch = null
        return
      }
      touch = { id: event.pointerId, x: event.clientX, y: event.clientY, latched: false }
    })
    canvas.addEventListener('pointermove', event => {
      if (touch?.id !== event.pointerId) return
      const dx = event.clientX - touch.x
      const dy = event.clientY - touch.y
      if (!touch.latched) {
        if (Math.abs(dy) > 7 && Math.abs(dy) >= Math.abs(dx)) {
          touch = null
          return
        }
        if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.3) return
        touch.latched = true
      }
      this.orbit(-dx * 0.011, 0)
      touch.x = event.clientX
      touch.y = event.clientY
    })
    for (const eventName of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      canvas.addEventListener(eventName, event => {
        if (event.pointerId === touch?.id) touch = null
      })
    }
  }

  resize() {
    const { clientWidth: width, clientHeight: height } = this.canvas
    if (!width || !height) return
    this.gpu.setPixelRatio(Math.min(devicePixelRatio, 1.7))
    this.gpu.setSize(width, height, false)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    this.ink.uniforms.scale.value = Math.min(height, 760) * .025 * this.gpu.getPixelRatio()
    this.render()
  }

  render() {
    if (this.lost) return
    this.gpu.render(this.scene, this.camera)
    if (!this.seam.visible || !this.corners || !this.cloud.geometry.getAttribute('position')?.count) {
      this.onSectionPoint(null)
      return
    }
    const usable = this.corners
      .map(world => ({ world, screen: world.clone().project(this.camera) }))
      .filter(({ screen }) => Math.abs(screen.x) < .97 && Math.abs(screen.y) < .95 && Math.abs(screen.z) < 1)
      .sort((a, b) => b.screen.x - a.screen.x)
    const point = usable[0]
    if (!point) {
      this.onSectionPoint(null)
      return
    }
    const pixelsPerMeter = (point.world.clone().addScaledVector(this.up, .1).project(this.camera).y - point.screen.y) *
      this.canvas.clientHeight * 5
    this.onSectionPoint({
      x: (point.screen.x + 1) * 50,
      y: (1 - point.screen.y) * 50,
      pixelsPerMeter,
    })
  }
}
