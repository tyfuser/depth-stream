import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { chromium, devices } from 'playwright'
import { preview } from 'vite'
import { Fusion } from '../src/fusion.js'
import { plyBuffer } from '../src/geometry.js'
import { parsePacket } from '../src/packet.js'

let browser
let server
let url

before(async () => {
  server = await preview({ base: '/depth-stream/', preview: { host: '127.0.0.1', port: 0 } })
  url = server.resolvedUrls.local[0]
  browser = await chromium.launch({
    channel: process.env.DEPTH_BROWSER_CHANNEL,
    args: process.env.CI ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
  })
}, { timeout: 30000 })

after(async () => {
  await browser?.close()
  await server?.close()
})

async function open(t, settings) {
  const context = await browser.newContext(settings)
  t.after(() => context.close())
  const page = await context.newPage()
  const poster = page.waitForResponse(response => /desk-opening(-mobile)?\.webp$/.test(response.url()))
  await page.goto(url)
  assert.equal((await poster).status(), 200)
  await page.locator('#play:not([disabled])').waitFor()
  assert.equal(await page.locator('#source-frame').textContent(), '56 / 72')
  assert.equal(await page.locator('#point-count').textContent(), '78,408 points')
  return page
}

test('the section grip moves through a fixed observed frame', { timeout: 90000 }, async (t) => {
  const page = await open(t, { viewport: { width: 1280, height: 720 } })
  const time = await page.locator('#time').textContent()
  await page.getByRole('radio', { name: 'Section', exact: true }).check()
  const grip = page.getByRole('button', { name: 'Move slice up or down with the arrow keys' })
  await grip.waitFor()
  const initialOffset = await page.locator('#offset').textContent()
  const { x, y, width, height } = await grip.boundingBox()
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + width / 2, y + height / 2 - 44, { steps: 7 })
  await page.mouse.up()

  assert.notEqual(await page.locator('#offset').textContent(), initialOffset)
  assert.equal(await page.locator('#time').textContent(), time)
  await page.getByRole('radio', { name: 'Depth', exact: true }).check()
  assert.equal(await page.locator('#source-frame').textContent(), '56 / 72')
  assert.equal(await page.locator('#sensor').getAttribute('aria-label'), 'Registered sensor depth frame')
  await page.getByRole('radio', { name: 'Color', exact: true }).check()
  assert.equal(await grip.isVisible(), false)
})

test('a rapid seek and voxel change exports the matching cloud under the Pages base', { timeout: 90000 }, async (t) => {
  const page = await open(t, devices['iPhone 13'])
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390)
  await page.locator('#timeline').evaluate(slider => {
    for (const value of [71, 38, 0, 12]) {
      slider.value = String(value)
      slider.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  await page.getByLabel('Voxel size').selectOption('.018')
  await page.waitForFunction(() => document.querySelector('#source-frame').textContent === '13 / 72' &&
    !document.querySelector('#export').disabled)

  const event = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export PLY' }).tap()
  const download = await event
  assert.equal(download.suggestedFilename(), 'freiburg-desk-frame-13.ply')
  const actual = await readFile(await download.path())
  const zipped = await readFile(new URL('../public/freiburg-desk.rgbd.gz', import.meta.url))
  const raw = gunzipSync(zipped)
  const packet = parsePacket(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
  const expected = plyBuffer(new Fusion(packet).seek(12, .018))
  assert.deepEqual(actual, Buffer.from(expected))

  await page.locator('#file').setInputFiles({ name: 'bad.rgbd', mimeType: 'application/octet-stream', buffer: Buffer.from('broken packet') })
  await page.getByText('This file is missing the RDS1 signature.').waitFor()
  assert.equal(await page.locator('#source-frame').textContent(), '13 / 72')
  assert.equal(await page.getByRole('button', { name: 'Export PLY' }).isEnabled(), true)
})
