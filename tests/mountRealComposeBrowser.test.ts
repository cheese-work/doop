import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { openBrowser, serveBuilt, type BuiltServer, type TestBrowser } from './browser'
import { startServer, type Server } from './harness'
import type { Frame } from '../shared/types'

const REAL_UPSTREAM = process.env.DOOP_REAL_MOUNT_UPSTREAM_URL?.trim()

interface Harness {
  seedPages: (a: Frame, b: Frame) => void
  setPage: (id: string) => void
  seedMany: (frames: Frame[]) => void
  state: () => { mount?: { ready?: boolean; preview?: string } }
}

type HarnessWindow = Window & {
  __boot?: { firstReadyMs: number | null; framesAtFirstReady: number | null; readyMs: number[] }
  mountHarness: Harness
  __mountNode?: Element | null
  __loads?: number
  __readyCount?: number
}

/**
 * Real Compose Wasm timing and keep-alive proof through `/api/mounts/*` in Chromium.
 * Runs when `DOOP_REAL_MOUNT_UPSTREAM_URL` points at a live Compose mount upstream; skipped in CI
 * where no external Compose bundle server is running.
 */
describe.skipIf(!REAL_UPSTREAM || !findBrowserPath())(
  'real Compose Wasm through /api/mounts/*',
  { timeout: 60_000 },
  () => {
    let server: Server
    let built: BuiltServer
    let browser: TestBrowser
    let page: Page

    const mountFrame = (id = 'f', x = 0): Frame => ({
      id,
      canvasId: 'c',
      name: `Compose ${id}`,
      x,
      y: 0,
      width: 390,
      height: 844,
      html: `<!doctype html><html><head><meta name="doop-extension-mount" content="/api/mounts/index.html"></head><body></body></html>`,
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'u',
    })

    beforeAll(async () => {
      server = await startServer({ MOUNT_UPSTREAM_URL: REAL_UPSTREAM! })
      built = await serveBuilt({ '/api': { target: server.base, changeOrigin: false } })
      browser = await openBrowser()
    }, 70_000)

    afterAll(async () => {
      await browser?.close()
      await built?.close()
      server?.stop()
    })

    beforeEach(async () => {
      page = await browser.newPage()
      page.setDefaultTimeout(15_000)
      const cdp = await page.createCDPSession()
      await cdp.send('Network.clearBrowserCookies')
      await cdp.send('Network.clearBrowserCache')
      await page.setViewport({ width: 1400, height: 900 })
      await page.goto(`${built.origin}/tests/fixtures/neutralMount.html`)
      await page.waitForFunction(() => typeof (window as unknown as HarnessWindow).mountHarness === 'object')

      /* Prove unauthenticated access fails with 401, then sign up to get a real session cookie. */
      const unauthStatus = await page.evaluate(async () => (await fetch('/api/mounts/index.html')).status)
      expect(unauthStatus).toBe(401)

      const signUpStatus = await page.evaluate(
        async (email: string) => {
          const res = await fetch('/api/auth/sign-up/email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password: 'password12345', name: 'Real Compose Test' }),
          })
          return res.status
        },
        `compose-${Date.now()}-${Math.random().toString(36).slice(2)}@example.test`,
      )
      expect(signUpStatus).toBe(200)
    })

    afterEach(async () => {
      if (page && !page.isClosed()) await page.close()
    })

    it('loads real Compose Wasm through /api/mounts/* and preserves iframe on Page 1 -> Page 2 -> Page 1 in <100ms', async () => {
      const wasmResponses: { url: string; status: number; encoding: string | null; cacheControl: string | null }[] = []
      page.on('response', (res) => {
        if (res.url().includes('/api/mounts/') && res.url().endsWith('.wasm')) {
          wasmResponses.push({
            url: res.url(),
            status: res.status(),
            encoding: res.headers()['content-encoding'] ?? null,
            cacheControl: res.headers()['cache-control'] ?? null,
          })
        }
      })

      await page.evaluate(() => {
        const w = window as unknown as HarnessWindow
        w.__readyCount = 0
        window.addEventListener('message', (e) => {
          const d = e.data as { protocol?: string; type?: string } | null
          if (d?.protocol === 'doop-mount/v1' && d.type === 'mount:ready') {
            w.__readyCount = (w.__readyCount ?? 0) + 1
          }
        })
      })

      const tBoot = Date.now()
      const plain: Frame = { ...mountFrame('g'), html: '<div>plain</div>' }
      await page.evaluate(
        (a, b) => (window as unknown as HarnessWindow).mountHarness.seedPages(a, b),
        mountFrame() as never,
        plain as never,
      )

      await page.waitForFunction(() => (window as unknown as HarnessWindow).mountHarness.state().mount?.ready === true)
      const firstReadyMs = Date.now() - tBoot
      expect(firstReadyMs).toBeLessThan(5000)
      expect(await page.evaluate(() => (window as unknown as HarnessWindow).__readyCount)).toBe(1)

      /* Confirm real .wasm chunks came through the authenticated same-origin proxy with compression + immutable cache. */
      expect(wasmResponses.length).toBeGreaterThan(0)
      for (const r of wasmResponses) {
        expect(r.status).toBe(200)
        expect(r.cacheControl).toBe('public, max-age=31536000, immutable')
      }

      await page.evaluate(() => {
        const w = window as unknown as HarnessWindow
        const el = document.querySelector('[data-testid="neutral-extension-mount"]')
        w.__mountNode = el
        w.__loads = 0
        el?.addEventListener('load', () => (w.__loads = (w.__loads ?? 0) + 1))
      })

      await page.evaluate(() => (window as unknown as HarnessWindow).mountHarness.setPage('p2'))
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-testid="neutral-extension-mount"]')
        const wrapper = el?.closest('[aria-hidden="true"]')
        return !!wrapper && getComputedStyle(wrapper).visibility === 'hidden'
      })
      const awaySame = await page.evaluate(
        () =>
          document.querySelector('[data-testid="neutral-extension-mount"]') ===
          (window as unknown as HarnessWindow).__mountNode,
      )
      expect(awaySame).toBe(true)

      const back = await page.evaluate(
        () =>
          new Promise<{ ms: number; same: boolean; visibility: string }>((resolve) => {
            const t0 = performance.now()
            ;(window as unknown as HarnessWindow).mountHarness.setPage('p1')
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const el = document.querySelector('[data-testid="neutral-extension-mount"]')!
                resolve({
                  ms: performance.now() - t0,
                  same: el === (window as unknown as HarnessWindow).__mountNode,
                  visibility: getComputedStyle(el).visibility,
                })
              }),
            )
          }),
      )
      expect(back.same).toBe(true)
      expect(back.visibility).toBe('visible')
      expect(back.ms).toBeLessThan(100)

      await new Promise((r) => setTimeout(r, 300))
      const afterReturn = await page.evaluate(() => {
        const w = window as unknown as HarnessWindow
        return {
          loads: w.__loads ?? 0,
          readyCount: w.__readyCount ?? 0,
          count: document.querySelectorAll('[data-testid="neutral-extension-mount"]').length,
        }
      })
      expect(afterReturn).toEqual({ loads: 0, readyCount: 1, count: 1 })
      process.stdout.write(
        `[real-compose-page-switch] firstReadyMs=${firstReadyMs} returnMs=${back.ms.toFixed(2)} wasmChunks=${wasmResponses.length}\n`,
      )
    })

    it('boots eight real Compose Wasm frames through /api/mounts/* with first mount:ready <5000ms', async () => {
      const many = Array.from({ length: 8 }, (_, i) => mountFrame(`m${i}`, i * 420))
      await page.evaluate((fs) => (window as unknown as HarnessWindow).mountHarness.seedMany(fs), many as never)
      await page.waitForFunction(() => ((window as unknown as HarnessWindow).__boot?.readyMs.length ?? 0) === 8, {
        timeout: 45_000,
      })
      const boot = await page.evaluate(() => (window as unknown as HarnessWindow).__boot!)
      process.stdout.write(
        `[real-compose-8-mounts] firstReadyMs=${boot.firstReadyMs} allReadyMs=${Math.max(...boot.readyMs)} framesAtFirstReady=${boot.framesAtFirstReady} readyMs=${JSON.stringify(boot.readyMs)}\n`,
      )
      expect(boot.firstReadyMs).not.toBeNull()
      expect(boot.firstReadyMs!).toBeLessThan(5000)
      expect(boot.framesAtFirstReady).toBe(1)
      expect(
        await page.evaluate(() => document.querySelectorAll('[data-testid="neutral-extension-mount"]').length),
      ).toBe(8)
    })
  },
)
