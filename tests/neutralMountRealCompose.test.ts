import { createServer, type Server } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import type { Frame } from '../shared/types'
import { fixtureUrl } from './browser'

/*
 * CHE-12682: the ordered stack and the catalog picker, driven through Doop's own UI against a REAL Compose wasm mount
 * (the erus p1-mount-wasm production dist), not the scripted neutralMountPage.html stand-in.
 * Opt in with DOOP_REAL_MOUNT_DIST=<erus>/spikes/compose-g2/p1-mount-wasm/build/dist/wasmJs/productionExecutable
 * (a Gradle build, X99 only); without it the suite is skipped, so CI is unchanged.
 */
const dist = process.env.DOOP_REAL_MOUNT_DIST
const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.css': 'text/css',
}

describe.skipIf(!findBrowserPath() || !dist)(
  'CHE-12682 stack + catalog against the real Compose mount',
  { timeout: 120_000 },
  () => {
    let browser: Browser
    let context: BrowserContext
    let page: Page
    let server: Server
    let origin = ''
    const errors: string[] = []

    beforeAll(async () => {
      const rig = inject('browserRig')
      if (!rig) throw new Error('missing browserRig')
      browser = await chromium.connectOverCDP(rig.wsEndpoint)
      server = createServer((req, res) => {
        const file = path.join(dist!, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname))
        const target = existsSync(file) && statSync(file).isDirectory() ? path.join(file, 'index.html') : file
        if (!target.startsWith(dist!) || !existsSync(target)) return void res.writeHead(404).end()
        res
          .writeHead(200, { 'content-type': MIME[path.extname(target)] ?? 'application/octet-stream' })
          .end(readFileSync(target))
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    })

    afterAll(async () => {
      await browser?.close()
      await new Promise((resolve) => server?.close(resolve))
    })

    beforeEach(async () => {
      errors.length = 0
      context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
      page = await context.newPage()
      page.on('pageerror', (e) => errors.push(`pageerror: ${e}`))
      page.on('console', (m) => {
        /* only the mount's own console: the Doop fixture page logs its own unrelated API 404s */
        if (m.type() === 'error' && m.location().url.startsWith(origin)) errors.push(`mount console.error: ${m.text()}`)
      })
      const session = await context.newCDPSession(page)
      await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
      await page.goto(fixtureUrl('neutralMount.html'))
      await page.waitForFunction(() => typeof window.mountHarness === 'object')
    })

    afterEach(async () => {
      await context?.close()
      expect(errors).toEqual([])
    })

    it('drag A below B re-renders the canvas in the new order; add and remove a catalog item; no console errors', async () => {
      const url = `${origin}/index.html?preview=ModifierStack`
      const frame: Frame = {
        id: 'f',
        canvasId: 'c',
        name: 'Compose',
        x: 0,
        y: 0,
        width: 480,
        height: 360,
        html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${url}"></head><body></body></html>`,
        createdAt: 0,
        updatedAt: 0,
        updatedBy: 'u',
      }
      await page.evaluate((f) => window.mountHarness.seed(f), frame)
      const iframe = page.locator('[data-testid="neutral-extension-mount"]')
      await iframe.waitFor()
      await page.waitForFunction(
        (u) => {
          const mount = window.mountHarness.state().mount
          return mount?.url === u && mount.ready && mount.nodes.length > 0
        },
        url,
        { timeout: 90_000 },
      )

      const catalog = await page.evaluate(() => window.mountHarness.state().mount?.stackCatalog)
      expect(catalog?.label).toBe('Modifiers')
      expect(catalog?.items.map((i: { id: string }) => i.id)).toEqual(
        expect.arrayContaining(['padding', 'background', 'accentBorder']),
      )

      /* select the "Stack target" node by clicking its text inside the real canvas */
      const box = (await iframe.boundingBox())!
      await page.mouse.click(box.x + 70, box.y + 60)
      await page.locator('[data-testid="mount-stack-section"]').waitFor()
      const stack = () => page.evaluate(() => window.mountHarness.state().mount?.selectedNode?.stack ?? [])
      const names = async () => (await stack()).map((i: { name: string }) => i.name)
      await expect.poll(names).toEqual(['padding', 'background'])
      const selectedId = await page.evaluate(() => window.mountHarness.state().mount?.selectedNode?.id)
      expect(selectedId).toBe('stack.target')

      const shot = () => page.screenshot({ clip: { x: box.x, y: box.y, width: box.width, height: box.height } })
      const before = await shot()

      /* drag A (padding) below B (background): the chain becomes background().padding() */
      const [a, b] = (await stack()).map((i: { id: string }) => i.id)
      await page
        .locator(`[data-testid="mount-stack-item-${b}"]`)
        .dragTo(page.locator(`[data-testid="mount-stack-item-${a}"]`))
      await expect.poll(names).toEqual(['background', 'padding'])
      expect(await page.evaluate(() => window.mountHarness.state().mount?.selectedNode?.id)).toBe('stack.target')
      await page.waitForTimeout(500)
      const after = await shot()
      expect(Buffer.compare(before, after)).not.toBe(0) /* the canvas re-rendered in the new order */

      /* add a catalog item through the picker, then remove it */
      await page.locator('[data-testid="mount-stack-add"]').click()
      await page.locator('[data-testid="mount-stack-search"]').fill('accent')
      await page.locator('[data-testid="mount-stack-picker-item-accentBorder"]').click()
      await expect.poll(async () => (await names()).includes('accentBorder')).toBe(true)
      const added = (await stack()).find((i: { name: string }) => i.name === 'accentBorder')!
      await page.locator(`[data-testid="mount-stack-remove-${added.id}"]`).click()
      await expect.poll(names).toEqual(['background', 'padding'])
    })
  },
)
