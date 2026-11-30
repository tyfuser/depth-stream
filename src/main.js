import './style.css'
import { elapsedFrame, plyBuffer } from './geometry.js'
import { MAX_BYTES, parsePacket } from './packet.js'
import { ScanViewport } from './viewport.js'

const $ = id => document.getElementById(id)
const image = $('sensor')
const imageContext = image.getContext('2d')
const timeline = $('timeline')
const slice = $('slice')
const resolution = $('resolution')
const exportButton = $('export')
const play = $('play')
const poster = $('poster')
const grip = $('cut-grip')
const countFormat = new Intl.NumberFormat('en')
let viewport
let session
let openAttempt = 0
let sequence = 0
let animation
let player = 'ready'
let section = false
let sensor = 'rgb'
let path = false
let graphicsMessage = ''
let gripPoint
let sliceDrag

const viewButtons = [$('home'), $('closer'), $('farther'), $('path'), slice, ...document.querySelectorAll('input[name="view"]')]
const scalar = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
const signed = value => `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(2)} m`

function readyMessage(text = '') {
  const status = $('work-status')
  status.textContent = text
  status.hidden = !text
}

try {
  viewport = new ScanViewport($('viewport'), (message) => {
    graphicsMessage = message
    readyMessage(graphicsMessage)
    grip.hidden = true
  }, point => {
    gripPoint = point
    grip.hidden = !point || !session?.committed
    if (!point) return
    grip.style.left = `${point.x}%`
    grip.style.top = `${point.y}%`
  })
} catch {
  graphicsMessage = '3D needs WebGL 2. Sensor preview, replay and PLY export remain available.'
  for (const control of viewButtons) control.disabled = true
  readyMessage(graphicsMessage)
}

function synchronizeExport() {
  exportButton.disabled = !session?.result?.positions.length ||
    player === 'playing' ||
    session.committed?.index !== session.desired?.index ||
    session.committed?.size !== session.desired?.size
}

function transport(state) {
  cancelAnimationFrame(animation)
  player = state
  play.dataset.running = String(state === 'playing')
  $('play-label').textContent = state === 'playing' ? 'Pause' : state === 'paused' ? 'Resume' : 'Replay capture'
  synchronizeExport()
}

function loadCapture(buffer, bundled) {
  const packet = parsePacket(buffer)
  const worker = new Worker(new URL('./fusion-worker.js', import.meta.url), { type: 'module' })
  const capture = { packet, worker, bundled, epoch: 0, pending: null, committed: null, desired: null, result: null }
  worker.addEventListener('message', ({ data }) => receive(capture, data))
  worker.addEventListener('error', () => {
    if (session === capture) {
      transport('ready')
      play.disabled = timeline.disabled = resolution.disabled = true
      exportButton.disabled = true
      readyMessage('The reconstruction worker stopped. Reopen the capture to try again.')
    }
  })
  const copy = buffer.slice(0)
  worker.postMessage({ type: 'load', buffer: copy, token: ++sequence }, [copy])
  session?.worker.terminate()
  session = capture
  transport('ready')
  play.disabled = timeline.disabled = resolution.disabled = true
  exportButton.disabled = slice.disabled = true
  $('sample').hidden = bundled
  viewport?.setCapture(packet.metadata, bundled)
  poster.hidden = !bundled || !poster.complete || !poster.naturalWidth
  readyMessage('Preparing point cloud…')
  const { title, frames } = packet.metadata
  $('capture').textContent = title
  $('capture-meta').textContent = bundled ? 'TUM RGB-D benchmark' : 'Local RGB-D capture'
  timeline.max = frames.length - 1
  capture.openFrame = bundled ? Math.min(frames.length - 1, 55) : frames.length - 1
  timeline.value = capture.openFrame
  $('time').textContent = '—'
  $('point-count').textContent = '— points'
  $('source-frame').textContent = '—'
  grip.hidden = true
  imageContext.clearRect(0, 0, image.width, image.height)
}

function loadError(message) {
  if (!session) $('sample').hidden = false
  readyMessage(message)
}

function fetchSample() {
  const attempt = ++openAttempt
  if (!session) readyMessage('Preparing recorded frames…')
  return fetch(`${import.meta.env.BASE_URL}freiburg-desk.rgbd.gz`)
    .then(async (response) => {
      if (!response.ok) throw new Error('The bundled capture could not be downloaded.')
      const bytes = await response.arrayBuffer()
      if (new Uint8Array(bytes, 0, 1)[0] === 0x1f) {
        return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      }
      return bytes
    })
    .then(buffer => {
      if (attempt === openAttempt) loadCapture(buffer, true)
    })
    .catch(error => {
      if (attempt === openAttempt) loadError(error.message)
    })
}

function request(index, explicit = false) {
  const capture = session
  if (!capture?.loaded) return
  if (explicit) capture.epoch++
  const size = Number(resolution.value)
  capture.desired = { index, size, epoch: capture.epoch }
  if (explicit && capture.committed) {
    const changed = capture.committed.index !== index || capture.committed.size !== size
    readyMessage(changed ? `Fusing frame ${index + 1}…` : graphicsMessage ||
      (capture.result.positions.length ? '' : 'No valid depth points in these frames.'))
  }
  synchronizeExport()
  dispatch(capture)
}

function dispatch(capture) {
  if (capture.pending || !capture.desired || !capture.loaded) return
  const { desired, committed } = capture
  if (committed?.index === desired.index && committed?.size === desired.size) {
    synchronizeExport()
    return
  }
  const next = { ...desired, token: ++sequence }
  capture.pending = next
  capture.worker.postMessage({ type: 'seek', ...next })
}

function receive(capture, data) {
  if (session !== capture) return
  if (data.type === 'loaded') {
    capture.loaded = true
    request(capture.openFrame)
    return
  }
  if (data.type === 'error' && !capture.loaded) {
    readyMessage(data.message)
    return
  }
  const pending = capture.pending
  if (!pending || data.token !== pending.token) return
  capture.pending = null
  if (data.type === 'error') {
    transport('ready')
    readyMessage(data.message)
    return
  }
  const desired = capture.desired
  const latest = desired.index === data.index && desired.size === data.size
  const forward = player === 'playing' && pending.epoch === desired.epoch &&
    data.index <= desired.index && data.size === desired.size
  if (data.type === 'points' && (latest || forward)) commit(capture, data)
  dispatch(capture)
}

function commit(capture, data) {
  const { packet } = capture
  const { frames } = packet.metadata
  const firstResult = !capture.result
  capture.committed = { index: data.index, size: data.size }
  capture.result = data
  const bounds = viewport?.setCloud(data)
  viewport?.atFrame(data.index)
  if (firstResult && bounds) {
    const low = Math.floor(bounds[0] * 100) / 100
    const high = Math.max(low + .01, Math.ceil(bounds[1] * 100) / 100)
    slice.min = low
    slice.max = high
    slice.value = capture.bundled ? scalar(-.77, low, high) : (low + high) / 2
    slice.disabled = false
  }
  updateSection()
  poster.hidden = Boolean(viewport) || !capture.bundled
  play.disabled = timeline.disabled = resolution.disabled = false
  timeline.value = data.index
  const time = frames[data.index].time
  const total = frames.at(-1).time
  $('time').textContent = `${time.toFixed(2)} / ${total.toFixed(2)} s`
  $('source-frame').textContent = `${String(data.index + 1).padStart(2, '0')} / ${frames.length}`
  timeline.setAttribute('aria-valuetext', `Frame ${data.index + 1} of ${frames.length}, ${time.toFixed(2)} seconds`)
  const points = countFormat.format(data.positions.length / 3)
  $('point-count').textContent = data.limited ? `${points} points · limit reached` : `${points} points`
  readyMessage(graphicsMessage || (!data.positions.length ? 'No valid depth points in these frames.' : ''))
  renderSensor()
  synchronizeExport()
}

function renderSensor() {
  if (!session?.committed) return
  const { packet, committed } = session
  const { width, height, depthScale } = packet.metadata
  const { depth, rgb } = packet.frame(committed.index)
  image.width = width
  image.height = height
  const frame = imageContext.createImageData(width, height)
  const color = sensor === 'rgb'
  for (let i = 0; i < depth.length; i++) {
    if (color) {
      frame.data[i * 4] = rgb[i * 3]
      frame.data[i * 4 + 1] = rgb[i * 3 + 1]
      frame.data[i * 4 + 2] = rgb[i * 3 + 2]
    } else {
      const meters = depth[i] * depthScale
      if (meters >= .25 && meters <= 5.5) {
        const shade = 1 - (meters - .25) / 5.25
        frame.data[i * 4] = 35 + shade * 220
        frame.data[i * 4 + 1] = 38 + shade * 168
        frame.data[i * 4 + 2] = 42 + shade * 76
      } else {
        frame.data[i * 4] = 21
        frame.data[i * 4 + 1] = 21
        frame.data[i * 4 + 2] = 21
      }
    }
    frame.data[i * 4 + 3] = 255
  }
  imageContext.putImageData(frame, 0, 0)
  image.setAttribute('aria-label', color ? 'Recorded color frame' : 'Registered sensor depth frame')
  $('sensor-caption').textContent = color ? 'Recorded color' : 'Measured depth · black marks unavailable samples'
  $('depth-key').hidden = color
}

function updateSection() {
  const offset = slice.valueAsNumber
  $('offset').textContent = viewport ? signed(offset) : '—'
  $('section-ruler').hidden = !section || !viewport
  $('section-key').hidden = !section || !viewport
  slice.setAttribute('aria-valuetext', `${signed(offset)} relative to the first camera`)
  viewport?.slice(section, offset)
}

function replay() {
  const capture = session
  if (!capture?.committed) return
  if (player === 'playing') {
    transport('paused')
    request(capture.committed.index, true)
    return
  }
  const { frames } = capture.packet.metadata
  const end = frames.at(-1).time
  const start = player === 'paused' ? frames[capture.committed.index].time : frames[0].time
  const started = performance.now()
  transport('playing')
  request(elapsedFrame(frames, start), true)
  const tick = (now) => {
    if (session !== capture || player !== 'playing') return
    const time = start + (now - started) / 1000
    const index = elapsedFrame(frames, time)
    if (index !== capture.desired.index) request(index)
    if (time >= end) transport('ready')
    else animation = requestAnimationFrame(tick)
  }
  animation = requestAnimationFrame(tick)
}

play.addEventListener('click', replay)
timeline.addEventListener('input', () => {
  transport('ready')
  request(Number(timeline.value), true)
})
resolution.addEventListener('change', () => {
  transport('ready')
  request(session.desired.index, true)
})
function setSlice(value) {
  slice.value = scalar(value, Number(slice.min), Number(slice.max)).toFixed(2)
  updateSection()
}

poster.addEventListener('load', () => {
  if (!session?.committed || !viewport && session.bundled) poster.hidden = false
})
poster.addEventListener('error', () => { poster.hidden = true })
slice.addEventListener('input', updateSection)
grip.addEventListener('pointerdown', (event) => {
  if (!gripPoint || event.button !== 0) return
  grip.setPointerCapture(event.pointerId)
  const scale = gripPoint.pixelsPerMeter
  sliceDrag = { id: event.pointerId, y: event.clientY, offset: slice.valueAsNumber, scale: Math.abs(scale) > 25 ? scale : 85 }
})
grip.addEventListener('pointermove', (event) => {
  if (sliceDrag?.id === event.pointerId) setSlice(sliceDrag.offset + (sliceDrag.y - event.clientY) / sliceDrag.scale)
})
grip.addEventListener('lostpointercapture', () => { sliceDrag = null })
grip.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  event.preventDefault()
  setSlice(slice.valueAsNumber + (event.key === 'ArrowUp' ? .04 : -.04))
})
$('viewport').addEventListener('keydown', (event) => {
  if (!viewport) return
  const arrows = { ArrowLeft: [-.12, 0], ArrowRight: [.12, 0], ArrowUp: [0, .11], ArrowDown: [0, -.11] }
  if (event.key in arrows) viewport.orbit(...arrows[event.key])
  else if (event.key === '+' || event.key === '=') viewport.zoom(.82)
  else if (event.key === '-') viewport.zoom(1.21)
  else if (event.key === 'Home') viewport.home()
  else return
  event.preventDefault()
})
$('home').addEventListener('click', () => viewport?.home())
$('closer').addEventListener('click', () => viewport?.zoom(.82))
$('farther').addEventListener('click', () => viewport?.zoom(1.21))
$('path').addEventListener('click', ({ currentTarget }) => {
  path = !path
  currentTarget.setAttribute('aria-pressed', String(path))
  const name = path ? 'Hide camera path' : 'Show camera path'
  currentTarget.setAttribute('aria-label', name)
  currentTarget.title = name
  viewport?.showPath(path)
})
for (const choice of document.querySelectorAll('input[name="view"]')) {
  choice.addEventListener('change', () => {
    section = choice.value === 'section'
    updateSection()
  })
}
for (const choice of document.querySelectorAll('input[name="sensor"]')) {
  choice.addEventListener('change', () => {
    sensor = choice.value
    renderSensor()
  })
}
$('open').addEventListener('click', () => $('file').click())
$('file').addEventListener('change', async ({ currentTarget }) => {
  const file = currentTarget.files[0]
  currentTarget.value = ''
  if (!file) return
  const attempt = ++openAttempt
  try {
    if (file.size > MAX_BYTES) throw new Error('Choose a valid .rgbd file smaller than 55 MB.')
    const buffer = await file.arrayBuffer()
    if (attempt === openAttempt) loadCapture(buffer, false)
  } catch (error) {
    if (attempt === openAttempt) loadError(error.message)
  }
})
$('sample').addEventListener('click', fetchSample)
exportButton.addEventListener('click', () => {
  if (exportButton.disabled) return
  const capture = session
  const data = new Blob([plyBuffer(capture.result)], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(data)
  const link = document.createElement('a')
  const name = capture.packet.metadata.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'depth-stream'
  link.download = `${name}-frame-${capture.committed.index + 1}.ply`
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
})

fetchSample()
