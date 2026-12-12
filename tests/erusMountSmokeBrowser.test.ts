import { createReadStream, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest'
import type { Frame } from '../shared/types'
import { fixtureUrl } from './browser'

/* CHE-12686 integration smoke: the real erus Compose wasm mount (a production
   `wasmJsBrowserDistribution`) inside doop's mount host, over the real
   cross-origin postMessage path. Opt-in: set ERUS_MOUNT_DIST to that dist
   directory. Without it the suite is skipped (CI has no erus build). */
const dist = process.env.ERUS_MOUNT_DIST

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.css': 'text/css',
}

describe.skipIf(!dist)('CHE-12686 erus mount smoke (drill-in, media playback)', { timeout: 120_000 }, () => {
  let server: Server
  let origin = ''
  let browser: Browser
  let context: BrowserContext
  let page: Page
  const errors: string[] = []

  const frameFor = (url: string): Frame => ({
    id: 'f',
    canvasId: 'c',
    name: 'Erus mount',
    x: 0,
    y: 0,
    width: 480,
    height: 900,
    html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${url}"></head><body></body></html>`,
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'u',
  })

  beforeAll(async () => {
    const root = dist!
    server = createServer((req, res) => {
      const path = normalize(new URL(req.url ?? '/', 'http://x').pathname).replace(/^(\.\.[/\\])+/, '')
      const file = join(root, path)
      try {
        if (!file.startsWith(root) || !statSync(file).isFile()) throw new Error('missing')
      } catch {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' })
      createReadStream(file).pipe(res)
    })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no server address')
    origin = `http://127.0.0.1:${address.port}`
    const rig = inject('browserRig')
    if (!rig) throw new Error('missing browserRig')
    browser = await chromium.connectOverCDP(rig.wsEndpoint)
  })

  afterAll(async () => {
    await browser?.close()
    await new Promise((ok) => server?.close(ok))
  })

  beforeEach(async () => {
    errors.length = 0
    context = await browser.newContext({ viewport: { width: 1400, height: 1000 } })
    page = await context.newPage()
    page.on('pageerror', (e) => errors.push(String(e)))
    /* the harness has no doop server, so its own /api calls 404; only the mount's origin counts here */
    page.on('response', (r) => {
      if (r.status() >= 400 && r.url().startsWith(origin)) errors.push(`${r.status()} ${r.url()}`)
    })
    page.on('console', (m) => {
      if (m.type() === 'error' && m.location().url.startsWith(origin)) errors.push(m.text())
    })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => typeof window.mountHarness === 'object')
  })

  afterEach(async () => {
    await context?.close()
    expect(errors).toEqual([])
  })

  async function seed(preview: string) {
    const url = `${origin}/index.html?preview=${preview}`
    await page.evaluate((frame) => window.mountHarness.seed(frame), frameFor(url))
    await page.locator('[data-testid="neutral-extension-mount"]').waitFor()
    await page.waitForFunction(
      (expected) => {
        const mount = window.mountHarness.state().mount
        return mount?.url === expected && mount.ready && mount.nodes.length > 0
      },
      url,
      { timeout: 60_000 },
    )
  }

  it('drill-in: Components used lists the mount components, opening one drills the Inspector in', async () => {
    await seed('TemplateHomePreview')
    await page.waitForFunction(() => (window.mountHarness.state().mount?.components.length ?? 0) > 0, null, {
      timeout: 30_000,
    })
    /* select the frame from its Layers row: the Components list shows under the selected frame */
    await page.click('[data-row-key="f"]')
    const toggle = page.locator('[data-testid="mount-components-toggle"]')
    await toggle.waitFor()
    expect(await toggle.textContent()).toMatch(/Components used \(\d+\)/)
    if ((await page.locator('[data-testid="mount-components-list"]').count()) === 0) await toggle.click()
    const row = page.locator('[data-testid="mount-component-row"]').first()
    const componentId = await row.getAttribute('data-component-id')
    expect(componentId).toBeTruthy()
    await row.locator('[data-testid="mount-component-open"]').click()
    await page.locator('[data-testid="mount-component-drillin"]').waitFor()
    await page.locator('[data-testid="mount-inspector"]').waitFor()
    /* the drill-in reached the mount: the store tracks the component and a node inside it is picked */
    await page.waitForFunction(
      (id) => {
        const s = window.mountHarness.state()
        return s.mount?.componentId === id && !!s.selected?.selector
      },
      componentId,
      { timeout: 15_000 },
    )
    expect(await page.locator('[data-testid="mount-component-node"]').count()).toBeGreaterThan(0)
  })

  it('media playback: ?preview=MediaPlaybackShowcase mounts in doop and its nodes are inspectable', async () => {
    await seed('MediaPlaybackShowcase')
    const box = (await page.locator('[data-testid="neutral-extension-mount"]').boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + 120)
    await page.locator('[data-testid="mount-inspector"]').waitFor({ timeout: 15_000 })
    const state = await page.evaluate(() => window.mountHarness.state())
    expect(state.selected?.frameId).toBe('f')
    expect(state.mount?.nodes.length).toBeGreaterThan(0)
  })
})
