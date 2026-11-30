function normalize(q) {
  const length = Math.hypot(...q)
  return q.map(value => value / length)
}

function multiply(a, b) {
  const [ax, ay, az, aw] = a
  const [bx, by, bz, bw] = b
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]
}

function matrix([x, y, z, w]) {
  return [
    1 - 2 * (y*y + z*z), 2 * (x*y - z*w), 2 * (x*z + y*w),
    2 * (x*y + z*w), 1 - 2 * (x*x + z*z), 2 * (y*z - x*w),
    2 * (x*z - y*w), 2 * (y*z + x*w), 1 - 2 * (x*x + y*y),
  ]
}

function transform(m, x, y, z) {
  return [m[0]*x + m[1]*y + m[2]*z, m[3]*x + m[4]*y + m[5]*z, m[6]*x + m[7]*y + m[8]*z]
}

export function cameraToFirst(pose, first) {
  const a = normalize(first.slice(3))
  const inverse = [-a[0], -a[1], -a[2], a[3]]
  const orientation = multiply(inverse, normalize(pose.slice(3)))
  const offset = transform(matrix(inverse), pose[0]-first[0], pose[1]-first[1], pose[2]-first[2])
  return { rotation: matrix(orientation), offset }
}

export function pointAt(u, v, meters, intrinsics, pose) {
  const x = (u - intrinsics.cx) * meters / intrinsics.fx
  const y = (v - intrinsics.cy) * meters / intrinsics.fy
  const [a, b, c] = transform(pose.rotation, x, y, meters)
  return [a + pose.offset[0], -b - pose.offset[1], -c - pose.offset[2]]
}

export function cameraPath(frames) {
  return frames.map(frame => {
    const { offset } = cameraToFirst(frame.pose, frames[0].pose)
    return [offset[0], -offset[1], -offset[2]]
  })
}

export function plyBuffer(result) {
  const count = result.positions.length / 3
  const header = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\ncomment Depth Stream, metres, first-camera coordinates\nelement vertex ${count}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n`)
  const output = new ArrayBuffer(header.length + count * 15)
  new Uint8Array(output).set(header)
  const writer = new DataView(output)
  for (let i = 0; i < count; i++) {
    const start = header.length + i * 15
    for (let axis = 0; axis < 3; axis++) {
      writer.setFloat32(start + axis * 4, result.positions[i * 3 + axis], true)
      writer.setUint8(start + 12 + axis, result.colors[i * 3 + axis])
    }
  }
  return output
}

export function mocapUp(pose) {
  const rotation = matrix(normalize(pose.slice(3)))
  return [rotation[6], -rotation[7], -rotation[8]]
}

export function cameraFrustum(metadata, frameIndex) {
  const { width, height, intrinsics, frames } = metadata
  const pose = cameraToFirst(frames[frameIndex].pose, frames[0].pose)
  const center = pointAt(intrinsics.cx, intrinsics.cy, 0, intrinsics, pose)
  const corners = [[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]]
    .map(([x, y]) => pointAt(x, y, .25, intrinsics, pose))
  return corners.flatMap((corner, index) => [
    ...center, ...corner, ...corner, ...corners[(index + 1) % corners.length],
  ])
}

export function elapsedFrame(frames, seconds) {
  let low = 0
  let high = frames.length - 1
  while (low < high) {
    const next = Math.ceil((low + high) / 2)
    if (frames[next].time <= seconds) low = next
    else high = next - 1
  }
  return low
}
