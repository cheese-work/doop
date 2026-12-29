import { readFileSync } from 'node:fs'
import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page } from 'puppeteer-core'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { openBrowser, serveBuilt, type BuiltServer, type TestBrowser } from './browser.ts'
import { startServerWithMountOrigin, type Server } from './harness.ts'
import { journeyFrames, surfaces } from './mountOverview.ts'

/**
 * Isolated mounts and the live budget (RC-549). The mount really is served by doop's proxy, so it is an opaque
 * origin, and Chrome draws no frame for such a page while it is off the screen: a runtime that says ready from a
 * frame never does there, and must not be holding one of the two live slots.
 */

let upstream: HttpServer
let server: Server
let built: BuiltServer
let browser: TestBrowser
let page: Page

beforeAll(async () => {
  const mountPage = readFileSync(new URL('fixtures/neutralMountPage.html', import.meta.url))
  upstream = createServer((req, res) => {
    if (!req.url?.startsWith('/apps/demo/main/?')) return void res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(mountPage)
  })
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r))
  server = await startServerWithMountOrigin({
    MOUNT_UPSTREAM_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
  })
  built = await serveBuilt({ '/api': { target: server.base, changeOrigin: false } })
  browser = await openBrowser()
  page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  /* the canvas page's own calls are answered here */
  await page.evaluateOnNewDocument(() => {
    if (window !== window.top) return
    Object.defineProperty(window, 'WebSocket', {
      value: class {
        static OPEN = 1
        readyState = 0
        close() {}
      },
    })
    const real = window.fetch.bind(window)
    window.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input), location.origin).pathname
      /* the mounts and the sign-up go to the server */
      if (!path.startsWith('/api/') || /^\/api\/(mount|auth\/sign-up)/.test(path)) return real(input, init)
      const user = { id: 'u', name: 'T', email: 't@example.test' }
      const body =
        path === '/api/auth/get-session'
          ? { user, session: { id: 's', userId: 'u' } }
          : path.endsWith('/fonts')
            ? []
            : path.endsWith('/bridge')
              ? { agentRef: null, agentName: null, agents: [], watcherSeenAt: null, status: 'no_agent_selected' }
              : {}
      return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }))
    }
  })
  await page.goto(`${built.origin}/tests/fixtures/canvasPage.html`)
  /* the proxy serves mounts to a signed-in viewer */
  await page.evaluate(async () => {
    await fetch('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'viewer@example.test', password: 'password12345', name: 'Viewer' }),
    })
  })
  await page.waitForFunction(() => !!window.canvasPageHarness && !!document.querySelector('.stage'))
}, 90_000)

afterAll(async () => {
  await browser?.close()
  await built?.close()
  await server?.stop()
  await new Promise((r) => upstream?.close(r))
})

/** The frame has a picture or a live page on screen. */
function shown(id: string) {
  return expect
    .poll(async () => (await surfaces(page)).find((s) => s.id === id)?.state ?? 'off stage', { timeout: 20_000 })
    .toMatch(/^(live|picture)$/)
}

it('keeps the live slots for mounts on the stage, so every frame brought there gets a picture', async () => {
  const frames = journeyFrames(8, (screen) => `/api/mounts/apps/demo/main/?screen=${screen}&boot=300&raf`)
  await page.evaluate((f) => window.canvasPageHarness.seed(f, {}), frames)
  await page.evaluate(() => window.canvasPageHarness.setViewport(200, 60, 1))
  await shown('Loading')
  await shown('Onboarding')
  /* long enough for the next boots to start, had anything off the stage been given a slot */
  await new Promise((r) => setTimeout(r, 3000))
  const booted = await page.$$eval('[data-mount-surface]:has(iframe)', (els) =>
    els.map((el) => (el as HTMLElement).dataset.mountSurface),
  )
  expect(booted.filter((id) => id !== 'Loading' && id !== 'Onboarding')).toEqual([])
  await page.evaluate(() => window.canvasPageHarness.setViewport(200 - 2844, 60, 1))
  await shown('ConnectedResult')
}, 90_000)

it('exports a mount that is off the stage from its live page', async () => {
  const [first] = journeyFrames(1, (screen) => `/api/mounts/apps/demo/main/?screen=${screen}&boot=300&raf`)
  const far = { ...first!, id: 'Far', name: 'Far', x: 20_000, height: 500 }
  await page.evaluate((f) => window.canvasPageHarness.seed([f], {}), far)
  await page.evaluate(() => window.canvasPageHarness.setViewport(200, 60, 1))
  const exported = page.evaluate(() => window.canvasPageHarness.exportMount('Far'))
  /* woken on the stage, where nothing of it may take the pointer: a drag would move the real frame */
  const hit = await page.waitForFunction(() => {
    const title = document.querySelector('[data-frame-title]')
    const box = title?.getBoundingClientRect()
    if (!box || box.left + box.width / 2 > innerWidth) return null
    return { title: title!.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) }
  })
  expect(await hit.jsonValue()).toEqual({ title: false })
  expect(await exported).toMatchObject({ png: true, atRest: false })
  /* and the frame is back where it belongs */
  expect(await page.$eval('[data-mount-surface="Far"]', (el) => el.getBoundingClientRect().left > innerWidth)).toBe(
    true,
  )
}, 90_000)
