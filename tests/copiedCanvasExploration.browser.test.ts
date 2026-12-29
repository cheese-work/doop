import assert from 'node:assert/strict'
import { chromium, type APIResponse, type Browser, type BrowserContext } from 'playwright-core'
import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import type { Canvas } from '../shared/types'
import { browserRig, serveBuilt } from './browser'
import { freePort, startServer, type Server } from './harness'

/* Fixed, local content for one replay. The original stays available as a control for the edit. */
const seed = [
  { name: 'Catalog', x: 0, heading: 'Browse the catalog' },
  { name: 'Checkout', x: 380, heading: 'Review your order' },
] as const

async function readJson<T>(response: APIResponse): Promise<T> {
  expect(response.ok(), `${response.status()} ${response.url()}: ${await response.text()}`).toBe(true)
  return (await response.json()) as T
}

describe.skipIf(!findBrowserPath())('seeded canvas exploration', () => {
  it('renders and saves edits on a canvas copy', { timeout: 60_000 }, async () => {
    const port = await freePort()
    const web = await serveBuilt({
      '/api': { target: `http://localhost:${port}` },
      '/ws': { target: `ws://localhost:${port}`, ws: true },
    })
    let server: Server | undefined
    let browser: Browser | undefined
    let context: BrowserContext | undefined
    try {
      server = await startServer({ PORT: String(port), BETTER_AUTH_URL: web.origin })
      browser = await chromium.connectOverCDP(browserRig().wsEndpoint)
      context = await browser.newContext({ baseURL: web.origin, viewport: { width: 1440, height: 900 } })
      const { request } = context

      await readJson(
        await request.post('/api/auth/sign-up/email', {
          headers: { Origin: web.origin },
          data: { email: 'explorer@test.dev', name: 'Explorer', password: 'password12345' },
        }),
      )
      const source = await readJson<Canvas>(await request.post('/api/canvases', { data: { name: 'Review seed' } }))
      for (const { name, x, heading } of seed) {
        await readJson(
          await request.post(`/api/canvases/${source.id}/frames`, {
            data: { name, x, y: 0, width: 320, height: 240, html: `<h1>${heading}</h1>` },
          }),
        )
      }
      const copy = await readJson<Canvas>(await request.post(`/api/canvases/${source.id}/duplicate`))
      expect(copy.id).not.toBe(source.id)
      expect(copy.frames.map((frame) => frame.name)).toEqual(seed.map((frame) => frame.name))

      const page = await context.newPage()
      page.setDefaultTimeout(8_000)
      const errors: string[] = []
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text())
      })
      page.on('pageerror', (error) => errors.push(error.message))

      const waitForContent = async (name: string, heading: string) => {
        const selector = `iframe[title="${name}"]`
        await page
          .frameLocator(selector)
          .getByRole('heading', { name: heading, exact: true })
          .waitFor()
          .catch((error: unknown) => {
            throw new Error(`Frame "${name}" did not render "${heading}"`, { cause: error })
          })
        const bounds = await page.locator(selector).boundingBox()
        assert.ok(bounds, `Frame "${name}" has no visible bounds`)
        return bounds
      }

      await page.goto(`/c/${copy.id}`)
      const [first, second] = seed
      const left = await waitForContent(first.name, first.heading)
      const right = await waitForContent(second.name, second.heading)
      expect(left.x + left.width, 'the seeded frames must not overlap').toBeLessThanOrEqual(right.x)

      const renamed = 'Checkout review'
      const target = copy.frames.find((frame) => frame.name === second.name)
      assert.ok(target, 'Checkout is present in the copy')
      const row = page.locator(`[data-row-key="${target.id}"]`)
      await row.getByText(second.name, { exact: true }).dblclick()
      const input = row.getByRole('textbox')
      await input.fill(renamed)
      const saved = page.waitForResponse(
        (res) => res.request().method() === 'PATCH' && new URL(res.url()).pathname === `/api/frames/${target.id}`,
      )
      await input.press('Enter')
      expect((await saved).ok()).toBe(true)
      await page.reload()
      await waitForContent(first.name, first.heading)
      await waitForContent(renamed, second.heading)

      const original = await readJson<Canvas>(await request.get(`/api/canvases/${source.id}`))
      expect(original.frames.map((frame) => frame.name)).toEqual(seed.map((frame) => frame.name))
      expect(errors, 'browser console errors and uncaught exceptions').toEqual([])
    } finally {
      try {
        await context?.close()
        await browser?.close()
      } finally {
        await Promise.all([web.close(), server?.stop()])
      }
    }
  })
})
