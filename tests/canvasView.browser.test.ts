import { symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import { pagePerTest } from './browser.ts'
let server: Server
let url: string
beforeAll(async () => {
  server = await startServer({
    NODE_ENV: 'production',
    BETTER_AUTH_SECRET: 'test-only-canvas-view-secret-at-least-32-characters',
    REQUIRE_EMAIL_VERIFICATION: 'false',
  })
  symlinkSync(path.resolve('dist'), path.join(server.dataDir, 'dist'), 'dir')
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
afterAll(() => server?.stop())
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
  expect(await page.evaluate(() => document.body.textContent)).not.toContain('Sign in to see this preview')
  await page.screenshot({ path: '../rc906-local-browser.png' })
}, 30000)
