import sharp from 'sharp'
import { createServer } from 'node:http'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import { symlinkSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client, startServerWithMountOrigin, type Server } from './harness.ts'
import { browserRig, pagePerTest } from './browser.ts'
let server: Server
let url: string
let savedFrameId: string
const upstream = createServer((req, res) => {
  if (req.url?.includes('meta.json')) {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ buildId: 'camera', sha: 'a'.repeat(40) }))
    return
  }
  res.setHeader('Content-Type', 'text/html')
  res.end(readFileSync('tests/fixtures/neutralMountPage.html'))
})
beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  if (!address || typeof address === 'string') throw new Error('no upstream')
  server = await startServerWithMountOrigin({
    MOUNT_UPSTREAM_URL: `http://127.0.0.1:${address.port}`,
    NODE_ENV: 'production',
    BETTER_AUTH_SECRET: 'test-only-canvas-view-secret-at-least-32-characters',
    REQUIRE_EMAIL_VERIFICATION: 'false',
  })
  symlinkSync(browserRig().builtDir, path.join(server.dataDir, 'dist'), 'dir')
  const owner = await new Client(server).signUp('browser-camera@test.dev', 'Camera')
  const key = ((await (await owner.post('/api/agent-keys', { name: 'browser camera' })).json()) as { secret: string })
    .secret
  const canvas = ((await (await owner.post('/api/canvases', { name: 'Camera proof' })).json()) as { id: string }).id
  await owner.post(`/api/canvases/${canvas}/frames`, {
    name: 'Visible proof',
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    html: '<!doctype html><html><body><h1>Canvas camera proof</h1></body></html>',
  })
  await owner.post(`/api/canvases/${canvas}/frames`, {
    name: 'Mounted proof',
    x: 440,
    y: 0,
    width: 390,
    height: 844,
    html: mountMarkerHtml('/api/mounts/apps/camera/main/'),
  })
  const saved = (await (
    await owner.post(`/api/canvases/${canvas}/frames`, {
      name: 'Saved mounted proof',
      x: 880,
      y: 0,
      width: 390,
      height: 844,
      html: mountMarkerHtml('/api/mounts/apps/camera/main/?screen=saved'),
    })
  ).json()) as { id: string }
  savedFrameId = saved.id
  const png = await sharp({ create: { width: 390, height: 844, channels: 4, background: '#e02030' } })
    .png()
    .toBuffer()
  expect(
    (
      await owner.post(`/api/frames/${saved.id}/mount-picture`, {
        buildId: 'camera',
        png: png.toString('base64'),
      })
    ).status,
  ).toBe(200)
  const r = await fetch(server.base + '/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'open_canvas_view', arguments: { canvas_id: canvas } },
    }),
  })
  const result = (await r.json()) as { result: { content: { text: string }[] } }
  const issued = new URL((JSON.parse(result.result.content[0]!.text) as { url: string }).url)
  url = server.base + issued.pathname + issued.hash
}, 70000)
afterAll(async () => {
  await server?.stop()
  await new Promise<void>((resolve) => upstream.close(() => resolve()))
})
const pages = pagePerTest()
it('opens a private canvas in a real browser with only the MCP-issued capability', async () => {
  const page = await pages.open()
  await page.setViewport({ width: 1600, height: 1000 })
  await page.goto(url)
  expect(await page.evaluate(() => location.hash)).toBe('')
  await page.click('#open')
  await page.waitForFunction(() => location.pathname.startsWith('/c/'))
  await expect
    .poll(
      async () =>
        Promise.all(
          page
            .frames()
            .map((frame) =>
              frame
                .evaluate(() => document.body?.textContent?.includes('Canvas camera proof') ?? false)
                .catch(() => false),
            ),
        ),
      { timeout: 15000 },
    )
    .toContain(true)
  await expect
    .poll(
      async () =>
        Promise.all(
          page
            .frames()
            .map((frame) =>
              frame.evaluate(() => document.body?.textContent?.includes('Hello mount') ?? false).catch(() => false),
            ),
        ),
      { timeout: 15000 },
    )
    .toContain(true)
  expect(await page.evaluate(() => document.body.textContent)).not.toContain('Sign in to see this preview')
  // At the overview zoom this frame must paint its durable picture, without a live mount.
  const selector = `[data-mount-surface="${savedFrameId}"] img[data-testid="mount-snapshot"]`
  const picture = await page.waitForSelector(selector, { visible: true })
  await page.waitForFunction(
    (selector) => {
      const img = document.querySelector<HTMLImageElement>(selector)
      return img?.complete && img.naturalWidth === 390
    },
    {},
    selector,
  )
  const bounds = await picture!.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.width).toBeGreaterThan(20)
  expect(bounds!.width).toBeLessThan(390)
  const pixel = await sharp(
    await page.screenshot({
      clip: {
        x: Math.round(bounds!.x + bounds!.width / 2),
        y: Math.round(bounds!.y + bounds!.height / 2),
        width: 1,
        height: 1,
      },
    }),
  )
    .removeAlpha()
    .raw()
    .toBuffer()
  expect([...pixel]).toEqual([224, 32, 48])
  await page.screenshot({ path: '../rc906-local-browser.png' })
}, 30000)
