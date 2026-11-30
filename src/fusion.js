import { cameraToFirst, pointAt } from './geometry.js'

const MAX_VOXELS = 180_000
const QUALITIES = new Set([.018, .028, .045])

export class Fusion {
  constructor(packet) {
    this.packet = packet
    this.voxels = new Map()
    this.index = -1
    this.size = -1
    this.limited = false
  }

  seek(index, size) {
    if (!Number.isInteger(index) || index < 0 || index >= this.packet.metadata.frames.length) throw new RangeError('Invalid frame index.')
    if (!QUALITIES.has(size)) throw new RangeError('Unsupported voxel size.')
    if (size !== this.size || index < this.index) {
      this.voxels.clear()
      this.limited = false
      this.index = -1
      this.size = size
    }
    while (this.index < index) this.integrate(++this.index)
    return this.snapshot()
  }

  integrate(index) {
    const { width, height, intrinsics, frames, depthScale } = this.packet.metadata
    const { depth, rgb } = this.packet.frame(index)
    const transform = cameraToFirst(frames[index].pose, frames[0].pose)
    const stride = width * height > 30_000 ? 2 : 1
    for (let v = 0; v < height; v += stride) {
      for (let u = 0; u < width; u += stride) {
        const pixel = v * width + u
        const meters = depth[pixel] * depthScale
        if (meters < .25 || meters > 5.5) continue
        const [x,y,z] = pointAt(u, v, meters, intrinsics, transform)
        if (![x, y, z].every(coordinate => Number.isFinite(coordinate) && Math.abs(coordinate) <= 25)) continue
        const m = rgb[pixel * 3]
        const n = rgb[pixel * 3 + 1]
        const o = rgb[pixel * 3 + 2]
        // Keep the key numeric. The ±25 m clip and supported voxel sizes stay inside 4096 cells per axis.
        const key = ((Math.floor(x / this.size) + 2048) * 4096 + Math.floor(y / this.size) + 2048) * 4096 + Math.floor(z / this.size) + 2048
        const cell = this.voxels.get(key)
        if (cell) {
          cell.x += x; cell.y += y; cell.z += z; cell.r += m; cell.g += n; cell.b += o; cell.count++
        } else if (this.voxels.size < MAX_VOXELS) {
          this.voxels.set(key, { x, y, z, r: m, g: n, b: o, count: 1, firstSeen: index })
        } else this.limited = true
      }
    }
  }

  snapshot() {
    const positions = new Float32Array(this.voxels.size * 3)
    const colors = new Uint8Array(this.voxels.size * 3)
    const firstSeen = new Uint16Array(this.voxels.size)
    let i = 0
    for (const point of this.voxels.values()) {
      const j = i * 3
      positions[j] = point.x / point.count
      positions[j+1] = point.y / point.count
      positions[j+2] = point.z / point.count
      colors[j] = Math.round(point.r / point.count)
      colors[j+1] = Math.round(point.g / point.count)
      colors[j+2] = Math.round(point.b / point.count)
      firstSeen[i] = point.firstSeen
      i++
    }
    return { positions, colors, firstSeen, limited: this.limited }
  }
}
