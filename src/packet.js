const MAGIC = 'RDS1'
export const MAX_BYTES = 55 * 1024 * 1024
const MAX_IMAGES = 150

export function parsePacket(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 12 || buffer.byteLength > MAX_BYTES) {
    throw new TypeError('Choose a valid .rgbd file smaller than 55 MB.')
  }
  const data = new DataView(buffer)
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4))
  if (magic !== MAGIC) throw new Error('This file is missing the RDS1 signature.')
  const headerBytes = data.getUint32(4, true)
  const begin = 8 + headerBytes
  if (headerBytes < 2 || headerBytes > 1_000_000 || begin > buffer.byteLength || begin % 2) throw new Error('Invalid packet header length.')
  let header
  try { header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, headerBytes))) }
  catch { throw new Error('The packet header is not valid JSON.') }
  const { width, height, intrinsics, frames, depthScale } = header ?? {}
  const pixels = width * height
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || width > 640 || height > 480 || pixels % 2) throw new Error('The frame dimensions are outside the supported range.')
  if (!intrinsics ||
    !['fx', 'fy'].every(key => Number.isFinite(intrinsics[key]) && intrinsics[key] >= .01 && intrinsics[key] <= 100_000) ||
    !['cx', 'cy'].every(key => Number.isFinite(intrinsics[key]) && Math.abs(intrinsics[key]) < 4096)) {
    throw new Error('Valid camera intrinsics are required.')
  }
  if (!Number.isFinite(depthScale) || depthScale <= 0 || depthScale > .1) throw new Error('The packet is missing its metric depth scale.')
  if (!Array.isArray(frames) || frames.length < 2 || frames.length > MAX_IMAGES) throw new Error('Provide between 2 and 150 frames.')
  if (begin + frames.length * pixels * 5 !== buffer.byteLength) throw new Error('The RGB and depth buffers do not match the header.')
  let previous = -1
  for (const frame of frames) {
    const pose = frame?.pose
    if (!Number.isFinite(frame?.time) || frame.time < 0 || frame.time <= previous || frame.time > 600 || !Array.isArray(pose) || pose.length !== 7 || !pose.every(Number.isFinite)) throw new Error('Frames require increasing timestamps and a finite camera pose.')
    const norm = Math.hypot(...pose.slice(3))
    if (norm < .5 || norm > 1.5) throw new Error('A camera orientation is invalid.')
    if (pose.slice(0, 3).some(coordinate => Math.abs(coordinate) > 1_000_000)) throw new Error('A camera position is out of range.')
    previous = frame.time
  }
  return {
    metadata: { width, height, intrinsics, frames, depthScale, title: typeof header.title === 'string' ? header.title.slice(0, 100) : 'Imported capture' },
    frame(index) {
      if (!Number.isInteger(index) || index < 0 || index >= frames.length) throw new RangeError('Frame index is outside the capture.')
      const offset = begin + index * pixels * 5
      return { depth: new Uint16Array(buffer, offset, pixels), rgb: new Uint8Array(buffer, offset + pixels * 2, pixels * 3) }
    },
  }
}
