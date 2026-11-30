import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { cameraPath, cameraToFirst, plyBuffer, pointAt } from '../src/geometry.js'
import { Fusion } from '../src/fusion.js'
import { parsePacket } from '../src/packet.js'

const firstPose = [0, 0, 0, 0, 0, 0, 1]
const intrinsics = { fx: 3, fy: 3, cx: 1, cy: .5 }

function packetFixture(mutate = () => {}) {
  const metadata = {
    width: 4,
    height: 2,
    intrinsics: { ...intrinsics },
    depthScale: .001,
    frames: [{ time: 0, pose: [...firstPose] }, { time: 1, pose: [...firstPose] }],
  }
  mutate(metadata)
  let header = new TextEncoder().encode(JSON.stringify(metadata))
  if (header.length % 2) header = new TextEncoder().encode(JSON.stringify(metadata) + ' ')
  const packet = new ArrayBuffer(8 + header.length + 80)
  const bytes = new Uint8Array(packet)
  bytes.set(new TextEncoder().encode('RDS1'))
  new DataView(packet).setUint32(4, header.length, true)
  bytes.set(header, 8)
  for (const index of [0, 1]) {
    const offset = 8 + header.length + 40 * index
    new Uint16Array(packet, offset, 8).fill(1000)
    new Uint8Array(packet, offset + 16, 24).fill(index ? 200 : 100)
  }
  return packet
}

test('the camera optical axis, translation and export use first-camera metres', () => {
  const pose = cameraToFirst([1, 2, 3, 0, 0, 0, 1], firstPose)
  assert.deepEqual(pointAt(1, .5, 1, intrinsics, pose), [1, -2, -4])
  assert.deepEqual(cameraPath([{ pose: firstPose }, { pose: [1, 2, 3, 0, 0, 0, 1] }])[1], [1, -2, -3])
  const result = plyBuffer({ positions: new Float32Array([1, -2, -4]), colors: new Uint8Array([25, 50, 75]) })
  const header = new TextDecoder().decode(new Uint8Array(result).slice(0, -15))
  assert.match(header, /format binary_little_endian 1.0/)
  assert.match(header, /element vertex 1/)
  const vertex = new DataView(result, result.byteLength - 15)
  assert.equal(vertex.getFloat32(8, true), -4)
  assert.equal(vertex.getUint8(14), 75)
})

test('overlapping frames merge in voxel space and timeline rewind is deterministic', () => {
  const packet = parsePacket(packetFixture())
  const fusion = new Fusion(packet)
  const first = fusion.seek(0, .028)
  const fused = fusion.seek(1, .028)
  assert.equal(fused.positions.length, first.positions.length)
  assert.ok(fused.colors.every(value => value === 150))
  assert.deepEqual(fusion.seek(0, .028), first)
  assert.deepEqual(fusion.seek(1, .028), fused)
})

test('packets reject extreme camera data and out-of-range times', () => {
  assert.throws(() => parsePacket(packetFixture(header => { header.intrinsics.fx = Number.MIN_VALUE })), /intrinsics/)
  assert.throws(() => parsePacket(packetFixture(header => { header.frames[1].pose[0] = 1e307 })), /position/)
  assert.throws(() => parsePacket(packetFixture(header => { header.frames[1].pose[6] = 2 })), /orientation/)
  assert.throws(() => parsePacket(packetFixture(header => { header.frames[0].time = -.5 })), /timestamps/)
})

test('the bundled TUM capture adds real coverage and preserves finite point coordinates', async () => {
  const gzip = await readFile(new URL('../public/freiburg-desk.rgbd.gz', import.meta.url))
  const raw = gunzipSync(gzip)
  const packet = parsePacket(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
  const fusion = new Fusion(packet)
  const start = fusion.seek(0, .028)
  const end = fusion.seek(packet.metadata.frames.length - 1, .028)
  assert.equal(packet.metadata.frames.length, 72)
  assert.ok(end.positions.length > 2 * start.positions.length)
  assert.ok(end.positions.every(Number.isFinite))
  assert.ok(end.firstSeen.some(index => index > 40))
})
