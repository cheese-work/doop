import { symlinkSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { browserRig, pagePerTest } from './browser.ts'
import { Client, startServer, type Server } from './harness.ts'

let server: Server
let canvasId: string
let visitor: Client
const pages = pagePerTest()

beforeAll(async () => {
  server = await startServer({
    NODE_ENV: 'production',
    BETTER_AUTH_SECRET: 'test-only-canvas-access-secret-value',
    REQUIRE_EMAIL_VERIFICATION: 'false',
  })
  symlinkSync(browserRig().builtDir, path.join(server.dataDir, 'dist'), 'dir')
  const owner = await new Client(server).signUp('private-owner@example.test', 'Canvas owner')
  visitor = await new Client(server).signUp('private-visitor@example.test', 'Canvas visitor')
  const created = await owner.post('/api/canvases', { name: 'Private canvas' })
  expect(created.ok).toBe(true)
  const { id } = (await created.json()) as { id: string }
  canvasId = id
}, 60_000)

afterAll(() => server?.stop())

it.each([1440, 390])('explains private canvas access at the original link at %ipx', async (width) => {
  const page = await pages.open()
  await page.setViewport({ width, height: 900 })
  await page
    .browserContext()
    .setCookie(...Array.from(visitor.cookies, ([name, value]) => ({ name, value, domain: 'localhost' })))

  for (const route of ['', '/proto']) {
    const url = `${server.base}/c/${canvasId}${route}?frame=example`
    await page.goto(url)
    await page.waitForFunction(
      () => location.pathname === '/' || document.querySelector('h1')?.textContent === 'Canvas access denied',
    )
    const screenshots = process.env.DOOP_CANVAS_ACCESS_SCREENSHOTS
    if (screenshots && route === '')
      await page.screenshot({ path: path.join(screenshots, `canvas-access-${width}.png`) })
    expect(page.url()).toBe(url)
    expect(await page.$eval('body', (body) => body.innerText)).toContain('Ask the canvas owner to share it with you.')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
})
