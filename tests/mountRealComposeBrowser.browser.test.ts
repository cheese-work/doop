import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import sharp from 'sharp'
import { findBrowserPath } from '../server/screenshot'
import { openBrowser, serveBuilt, type BuiltServer, type TestBrowser } from './browser'
import { startServerWithMountOrigin, type Server } from './harness'
import type { Frame } from '../shared/types'

const REAL_UPSTREAM = process.env.DOOP_REAL_MOUNT_UPSTREAM_URL?.trim()
/** The mount screen the crop cases load: a real path under `/api/mounts/` (a bare `/api/mounts/` is not a mount). */
const REAL_MOUNT_URL =
  process.env.DOOP_REAL_MOUNT_URL?.trim() || '/api/mounts/apps/showcase/main/?preview=MediaPlaybackShowcase'

interface Harness {
  setViewport: (x: number, y: number, zoom: number) => void
  setPlayback: (frameId: string, paused: boolean) => void
  seedPages: (a: Frame, b: Frame) => void
  setPage: (id: string) => void
  seedMany: (frames: Frame[]) => void
  state: () => { mount?: { ready?: boolean; preview?: string; capabilities?: string[] } }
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
      server = await startServerWithMountOrigin({ MOUNT_UPSTREAM_URL: REAL_UPSTREAM! })
      built = await serveBuilt({ '/api': { target: server.base, changeOrigin: false } })
      browser = await openBrowser()
    }, 70_000)

    afterAll(async () => {
      await browser?.close()
      await built?.close()
      await server?.stop()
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
        if (res.url().includes('/api/mount-files/') && res.url().endsWith('.wasm')) {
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
    /* CHE-13044 S3 (S4 items 1 and 2 as assertions, so the X99 run is one command). The crop cases use a mount URL that
       is not a `.html` file: `DOOP_REAL_MOUNT_URL` (default the showcase media screen) is a Compose screen route, the
       shape `isHtmlVectorMount` and the tile path treat as a real mount, and the shape the mount runtime serves. They run at both S4 window sizes, 1920 x 1080
       and 2560 x 1440, at device scale factor 2. Motion is measured on two known regions of the screen under test,
       each by its own pixel difference, so the run names them: DOOP_REAL_MOUNT_ANIMATION_RECT and
       DOOP_REAL_MOUNT_VIDEO_RECT, each `x,y,width,height` in the frame's own dp. With an upstream set and a region
       missing or invalid the cases FAIL and say which; they are never skipped or weakened to a whole-frame measure.
       Without an upstream the whole file skips (CI has none). */
    type Rect = { x: number; y: number; width: number; height: number }
    const regionFromEnv = (name: string): Rect => {
      const raw = process.env[name]?.trim() ?? ''
      const n = raw.split(',').map((v) => Number(v.trim()))
      if (raw === '' || n.length !== 4 || !n.every(Number.isFinite) || n[2]! <= 0 || n[3]! <= 0) {
        throw new Error(
          `${name} is ${raw === '' ? 'not set' : `invalid (${JSON.stringify(raw)})`}: give the region as "x,y,width,height" in the frame's dp, width and height above 0`,
        )
      }
      return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! }
    }
    /** a paused control is still when two reads in a row show at most this share of changed pixels */
    const PAUSED_SHARE_MAX = 0.0005
    /** the gap between two paused reads, and the longest a paused control may take to settle */
    const PAUSE_POLL_GAP_MS = 1500
    const PAUSE_SETTLE_DEADLINE_MS = 10_000
    /** a case at 2560 x 1440 and device scale 2 takes longer than the file's 60 s */
    const CROP_CASE_TIMEOUT_MS = 180_000
    const S4_WINDOWS = [
      { width: 1920, height: 1080 },
      { width: 2560, height: 1440 },
    ]
    describe('live client crop at deep zoom', () => {
      const composeFrame = (): Frame => ({
        ...mountFrame('c'),
        html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${REAL_MOUNT_URL}"></head><body></body></html>`,
      })
      /** the page's live window, in CSS px */
      const windowSize = () => {
        const v = page.viewport()
        if (!v) throw new Error('the page has no viewport')
        return { width: v.width, height: v.height }
      }
      /** the camera at `zoom` with the middle of `rect` (frame dp) in the middle of the active window */
      const centerOn = (rect: Rect, zoom: number) => {
        const win = windowSize()
        return page.evaluate(
          (cx, cy, z, w, h) =>
            (window as unknown as HarnessWindow).mountHarness.setViewport(
              w / 2 - 300 * z - cx * z,
              h / 2 - 80 * z - cy * z,
              z,
            ),
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
          zoom,
          win.width,
          win.height,
        )
      }
      const setPaused = (paused: boolean) =>
        page.evaluate((p) => (window as unknown as HarnessWindow).mountHarness.setPlayback('c', p), paused)
      /** the region's on-screen box now, cut to the active window */
      async function regionClip(rect: Rect, zoom: number) {
        const win = windowSize()
        const frame = (await (await page.$('[data-testid="neutral-mount-viewport"]'))!.boundingBox())!
        const x0 = Math.max(0, frame.x + rect.x * zoom)
        const y0 = Math.max(0, frame.y + rect.y * zoom)
        const x1 = Math.min(win.width, frame.x + (rect.x + rect.width) * zoom)
        const y1 = Math.min(win.height, frame.y + (rect.y + rect.height) * zoom)
        return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
      }
      /** the share of pixels in `clip` that differ between two screenshots taken 500 ms apart */
      async function changedShare(clip: Rect) {
        const shot = async () =>
          sharp(Buffer.from(await page.screenshot({ clip })))
            .ensureAlpha()
            .raw()
            .toBuffer()
        const a = await shot()
        await new Promise((r) => setTimeout(r, 500))
        const b = await shot()
        let changed = 0
        for (let i = 0; i < a.length; i += 4) {
          if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) changed++
        }
        return changed / (a.length / 4)
      }

      /**
       * a paused control repaints for a while (the pause seeks to frame 0 at 800% and 1600%): read until two
       * reads in a row are still, 1.5 s apart, and fail only when the deadline passes first
       */
      async function pausedSettle(clip: Rect) {
        const shares: number[] = []
        const deadline = Date.now() + PAUSE_SETTLE_DEADLINE_MS
        for (;;) {
          shares.push(await changedShare(clip))
          const n = shares.length
          if (n >= 2 && shares[n - 1]! <= PAUSED_SHARE_MAX && shares[n - 2]! <= PAUSED_SHARE_MAX) {
            return { settled: true, shares }
          }
          if (Date.now() >= deadline) return { settled: false, shares }
          await new Promise((r) => setTimeout(r, PAUSE_POLL_GAP_MS))
        }
      }

      it('has both motion regions named in the environment', () => {
        regionFromEnv('DOOP_REAL_MOUNT_ANIMATION_RECT')
        regionFromEnv('DOOP_REAL_MOUNT_VIDEO_RECT')
      })

      describe.each(S4_WINDOWS)('window $width x $height at device scale 2', (size) => {
        it.each([1.5, 3.34, 4, 8, 16])(
          'at %s x: no tile request, a crop at least as sharp as the zoom, animation and video moving, paused control still',
          async (zoom) => {
            const regions = {
              animation: regionFromEnv('DOOP_REAL_MOUNT_ANIMATION_RECT'),
              video: regionFromEnv('DOOP_REAL_MOUNT_VIDEO_RECT'),
            }
            await page.setViewport({ ...size, deviceScaleFactor: 2 })
            const tiles: string[] = []
            page.on('request', (req) => {
              if (/\/tile\?/.test(req.url())) tiles.push(req.url())
            })
            await page.evaluate(
              (a, b) => (window as unknown as HarnessWindow).mountHarness.seedPages(a, b),
              composeFrame() as never,
              { ...mountFrame('g'), html: '<div>plain</div>' } as never,
            )
            await page.waitForFunction(
              () => (window as unknown as HarnessWindow).mountHarness.state().mount?.ready === true,
            )
            const caps = await page.evaluate(
              () => (window as unknown as HarnessWindow).mountHarness.state().mount?.capabilities ?? [],
            )
            expect(caps).toEqual(expect.arrayContaining(['viewportCrop', 'playback']))
            expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2)
            await new Promise((r) => setTimeout(r, 500))
            tiles.length = 0
            const crops: string[] = []
            try {
              for (const [name, rect] of Object.entries(regions)) {
                await centerOn(rect, zoom)
                await page.waitForSelector('[data-testid="neutral-extension-mount"][data-mount-crop]')
                await new Promise((r) => setTimeout(r, 1000))
                const attr = await page.$eval('[data-testid="neutral-extension-mount"]', (el) =>
                  el.getAttribute('data-mount-crop'),
                )
                crops.push(`${name}=${attr}`)
                expect(Number(attr!.split('@')[1]), `${name}: crop ${attr}`).toBeGreaterThanOrEqual(zoom)
                const clip = await regionClip(rect, zoom)
                expect(clip.width, `${name} region is on screen`).toBeGreaterThan(0)
                expect(clip.height, `${name} region is on screen`).toBeGreaterThan(0)
                expect(await changedShare(clip), `${name} changed share while playing`).toBeGreaterThanOrEqual(0.005)
                await setPaused(true)
                const settle = await pausedSettle(clip)
                expect(settle.settled, `${name} paused shares ${settle.shares.join(', ')}`).toBe(true)
                await setPaused(false)
              }
            } finally {
              /* the values S4 records per case, printed whether or not an assertion below fails */
              process.stdout.write(
                `[real-compose-crop] window=${size.width}x${size.height} zoom=${zoom} tileRequests=${tiles.length} crops=${crops.join(' ')}\n`,
              )
            }
            expect(tiles, `tile requests: ${tiles.join(' | ')}`).toEqual([])
          },
          CROP_CASE_TIMEOUT_MS,
        )
      })
    })
  },
)
