/* The real-path rig of the S4 harness (CHE-13190, plan CHE-13044 r2 "X99 real-path check", items 3 to 8).
 *
 * It starts the production server of this checkout on a temp database (withLocalDoop, so `bun run build` first),
 * pointed at a real Compose mount host, signs up a throwaway account, creates a canvas with mount frames through
 * the API and opens it in Chrome like a person would. Everything after that goes through the UI the person
 * uses: the zoom pill's typed percent, the V and H keys, a click on the frame title, the Inspector's Export button.
 * Nothing is mocked and no store is poked.
 *
 * Environment:
 *   DOOP_REAL_MOUNT_UPSTREAM_URL  mount host, default http://127.0.0.1:18910 (the shared Compose host of CHE-13190)
 *   DOOP_REAL_MOUNT_URL           mount path in doop, default /api/mounts/apps/showcase/main/?preview=MediaPlaybackShowcase
 *   DOOP_REAL_MOUNT_VIDEO_RECT / DOOP_REAL_MOUNT_ANIMATION_RECT  regions in frame dp (defaults are the ones CHE-13068 measured)
 *   S4_WINDOWS                    "1920x1080,2560x1440" (default; both are required for a PASS)
 *   CHROME_PATH / CHROME_NO_SANDBOX  as server/screenshot.ts */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import sharp from 'sharp'
import { findBrowserPath } from '../../server/screenshot.ts'
import { withLocalDoop } from '../perf/measure-local.ts'
import { importCanvasExport } from '../perf/import-canvas-export.ts'
import {
  descendants,
  isGpuProcess,
  parseCropAttr,
  parsePpid,
  parseRect,
  parseVmRssKb,
  parseWindow,
  type CropAttr,
  type Raw,
  type Rect,
} from './lib.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export const UPSTREAM = (process.env.DOOP_REAL_MOUNT_UPSTREAM_URL ?? 'http://127.0.0.1:18910').trim()
export const MOUNT_URL = (
  process.env.DOOP_REAL_MOUNT_URL ?? '/api/mounts/apps/showcase/main/?preview=MediaPlaybackShowcase'
).trim()
/** the frame under test, in dp (CHE-13068 read these from the same preview) */
export const FRAME = { width: 390, height: 844 }
export const VIDEO_RECT: Rect = parseRect(process.env.DOOP_REAL_MOUNT_VIDEO_RECT ?? '12,48,366,592', 'VIDEO_RECT')
export const ANIMATION_RECT: Rect = parseRect(
  process.env.DOOP_REAL_MOUNT_ANIMATION_RECT ?? '12,654,366,82',
  'ANIMATION_RECT',
)
export const WINDOWS = (process.env.S4_WINDOWS ?? '1920x1080,2560x1440').split(',').map(parseWindow)
export const DSF = 2
/** Headless Chrome without these renders the mount in software: a 1560 x 1080 shot took 3.5 s, with them 0.5 s (X99, RTX 3060). S4_CHROME_ARGS replaces them. */
const DEFAULT_GPU_ARGS = '--ignore-gpu-blocklist --use-angle=gl-egl --enable-gpu-rasterization'

export interface RigOptions {
  window: { width: number; height: number }
  /** mount frames on the page; with `stacked` all at the same place, else side by side */
  frames?: number
  stacked?: boolean
  /** an iPhone Safari user agent: doop then takes the "constrained WebKit" path (isConstrainedWebKit) */
  constrainedWebKit?: boolean
  chromeArgs?: string[]
  /** the Inspector's export scale for this run */
  exportScale?: number
}

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'

export interface App {
  page: Page
  browser: Browser
  base: string
  canvasId: string
  options: Required<Pick<RigOptions, 'window' | 'frames'>>
  /** every `/tile?` request since the last `clearTiles()` */
  tiles: string[]
  clearTiles(): void
  /** loads of the first mount iframe since `watchLoads()` */
  loads(): Promise<number>
  watchLoads(): Promise<void>
  /** mount messages seen so far (performance.now() ms of the page) and the page clock now */
  /** every image blob the page made with URL.createObjectURL: page clock and decoded size */
  createdBlobs(): Promise<{ t: number; type: string; width: number; height: number }[]>
  mountMessages(): Promise<{ now: number; events: { t: number; type: string; from: number; crop?: boolean }[] }>
  /** the zoom of the camera, from the frame's own box */
  zoom(): Promise<number>
  /** type a percent in the zoom pill and wait for its label to show it */
  zoomTo(percent: number): Promise<void>
  /** select the first frame by its title, then zoom to the selection (Shift+2): the frame centred */
  focusFrame(): Promise<void>
  /** Escape, then the select or hand tool key */
  tool(tool: 'select' | 'hand'): Promise<void>
  /** the screen box of the first frame's viewport */
  frameBox(): Promise<Rect>
  /** the screen point of a frame dp point now */
  screenPoint(dpX: number, dpY: number): Promise<{ x: number; y: number }>
  /** pan with the wheel until the frame dp point is at `target` (default: the window centre) */
  centerOn(dpX: number, dpY: number, target?: { x: number; y: number }): Promise<void>
  /** the first iframe's `data-mount-crop`, parsed (null: no crop) */
  crop(index?: number): Promise<CropAttr | null>
  cropAttrs(): Promise<(string | null)[]>
  /** wait for a crop whose scale is at least `zoom` (or, with `none`, for no crop) */
  waitCrop(zoom: number, timeoutMs?: number): Promise<CropAttr>
  waitNoCrop(timeoutMs?: number): Promise<void>
  /** a screenshot of a screen rect, as raw RGBA */
  shot(clip: Rect, scale?: number): Promise<Raw>
  /** the Pause button of the selected mount, when it reads Pause */
  pause(): Promise<void>
  /** the Inspector's Export button, and the PNG it downloads */
  exportPng(label: string): Promise<{ file: string; width: number; height: number }>
  /** RSS in kB of the GPU process (and its children), null when /proc has none */
  gpuRssKb(): Promise<number | null>
  downloads: string
}

/** Chrome's own launch: the flags of server/screenshot.ts plus the S4 ones */
async function launch(opts: RigOptions): Promise<Browser> {
  const executablePath = findBrowserPath()
  if (!executablePath) throw new Error('No Chrome found: set CHROME_PATH')
  return puppeteer.launch({
    executablePath,
    headless: true,
    protocolTimeout: 300_000,
    defaultViewport: { ...opts.window, deviceScaleFactor: DSF },
    args: [
      '--no-first-run',
      '--disable-extensions',
      '--hide-scrollbars',
      `--force-device-scale-factor=${DSF}`,
      `--window-size=${opts.window.width},${opts.window.height}`,
      ...(process.env.CHROME_NO_SANDBOX ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
      ...(process.env.S4_CHROME_ARGS ?? DEFAULT_GPU_ARGS).split(/\s+/).filter(Boolean),
      ...(opts.chromeArgs ?? []),
    ],
  })
}

function readProc(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** GPU process RSS (kB), summed over every `--type=gpu-process` under the browser's pid */
export function gpuRssOf(browserPid: number): number | null {
  const table = new Map<number, number>()
  let entries: string[] = []
  try {
    entries = readdirSync('/proc').filter((n) => /^\d+$/.test(n))
  } catch {
    return null
  }
  for (const n of entries) {
    const stat = readProc(`/proc/${n}/stat`)
    const ppid = stat ? parsePpid(stat) : null
    if (ppid !== null) table.set(Number(n), ppid)
  }
  let total = 0
  let found = false
  for (const pid of descendants(table, browserPid)) {
    const cmd = readProc(`/proc/${pid}/cmdline`)
    if (!cmd || !isGpuProcess(cmd)) continue
    const rss = parseVmRssKb(readProc(`/proc/${pid}/status`) ?? '')
    if (rss !== null) {
      total += rss
      found = true
    }
  }
  return found ? total : null
}

export async function withMountApp<T>(opts: RigOptions, fn: (app: App) => Promise<T>): Promise<T> {
  const frames = opts.frames ?? 1
  process.env.MOUNT_UPSTREAM_URL = UPSTREAM
  const downloads = mkdtempSync(path.join(tmpdir(), 'doop-s4-dl-'))
  try {
    return await withLocalDoop(async (base, cookie) => {
      const canvasId = await importCanvasExport(base, cookie, {
        id: 's4',
        name: 'S4 mount zoom',
        pages: [{ id: 's4:page1', name: 'Page 1' }],
        frames: Array.from({ length: frames }, (_, i) => ({
          name: `Mount ${i + 1}`,
          x: opts.stacked ? 0 : i * (FRAME.width + 80),
          y: 0,
          width: FRAME.width,
          height: FRAME.height,
          html: `<!doctype html><html><head><meta name="doop-extension-mount" content="${MOUNT_URL}"></head><body></body></html>`,
        })),
      })
      const browser = await launch(opts)
      try {
        const page = await browser.newPage()
        page.setDefaultTimeout(30_000)
        await page.setViewport({ ...opts.window, deviceScaleFactor: DSF })
        for (const c of cookie.split('; ').filter(Boolean)) {
          const eq = c.indexOf('=')
          await page.setCookie({ name: c.slice(0, eq), value: c.slice(eq + 1), url: base })
        }
        if (opts.constrainedWebKit) {
          await page.setUserAgent(IPHONE_UA)
          const cdp = await page.createCDPSession()
          await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
        }
        const browserCdp = await browser.target().createCDPSession()
        await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads })
        const scale = opts.exportScale ?? 2
        await page.evaluateOnNewDocument((s: number) => {
          try {
            localStorage.setItem('doop:export-settings', JSON.stringify({ scale: s, format: 'png' }))
          } catch {
            /* no storage: the default scale stands and the item reports the size it got */
          }
          /* every document counts, the mounts' own too: a same-origin iframe adds to the top window's counter */
          const top = (() => {
            try {
              return window.top ?? window
            } catch {
              return window
            }
          })()
          const w = top as unknown as { __lost?: number }
          if (window === top) w.__lost = 0
          /* the mounts' own messages to the host: when each became ready, with which capabilities, and every snapshot answer.
           * The recorder sits on the top window only; `from` is the order in which a mount window first spoke. */
          if (window === top) {
            const made: { t: number; type: string; width: number; height: number }[] = []
            ;(window as unknown as { __blobs?: typeof made }).__blobs = made
            const orig = URL.createObjectURL.bind(URL)
            URL.createObjectURL = (obj: Blob | MediaSource) => {
              if (obj instanceof Blob && obj.type.startsWith('image/')) {
                const rec = { t: Math.round(performance.now()), type: obj.type, width: 0, height: 0 }
                made.push(rec)
                void createImageBitmap(obj).then(
                  (bmp) => {
                    rec.width = bmp.width
                    rec.height = bmp.height
                    bmp.close()
                  },
                  () => undefined,
                )
              }
              return orig(obj)
            }
          }
          if (window === top) {
            const rec = {
              events: [] as { t: number; type: string; from: number; crop?: boolean }[],
              sources: [] as unknown[],
            }
            ;(window as unknown as { __mountMsgs?: typeof rec }).__mountMsgs = rec
            window.addEventListener('message', (e: MessageEvent) => {
              const d = e.data as { type?: unknown; capabilities?: unknown } | null
              if (!d || typeof d.type !== 'string') return
              if (d.type !== 'mount:ready' && d.type !== 'mount:snapshot' && d.type !== 'mount:snapshotError') return
              let from = rec.sources.indexOf(e.source)
              if (from < 0) from = rec.sources.push(e.source) - 1
              rec.events.push({
                t: Math.round(performance.now()),
                type: d.type,
                from,
                crop: Array.isArray(d.capabilities) ? d.capabilities.includes('viewportCrop') : undefined,
              })
            })
          }
          window.addEventListener(
            'webglcontextlost',
            () => {
              w.__lost = (w.__lost ?? 0) + 1
            },
            true,
          )
        }, scale)
        const tiles: string[] = []
        page.on('request', (req) => {
          if (/\/tile\?/.test(req.url())) tiles.push(req.url())
        })
        await page.goto(`${base}/c/${canvasId}`, { waitUntil: 'domcontentloaded' })
        /* constrained WebKit draws static tiles, not the live mount element: wait for the frame itself */
        await page.waitForSelector(
          opts.constrainedWebKit ? '[data-frame-title]' : '[data-testid="neutral-extension-mount"]',
          {
            timeout: 120_000,
          },
        )

        const app: App = {
          page,
          browser,
          base,
          canvasId,
          options: { window: opts.window, frames },
          tiles,
          downloads,
          clearTiles: () => void (tiles.length = 0),
          async watchLoads() {
            await page.evaluate(() => {
              const w = window as unknown as { __loads?: number; __loadObserver?: MutationObserver }
              w.__loads = 0
              w.__loadObserver?.disconnect()
              const sel = '[data-testid="neutral-extension-mount"]'
              /* no named helpers in here: tsx wraps them in __name(), which the page does not have */
              document.querySelectorAll(sel).forEach((el) => {
                const tagged = el as Element & { __s4?: boolean }
                if (tagged.__s4) return
                tagged.__s4 = true
                el.addEventListener('load', () => (w.__loads = (w.__loads ?? 0) + 1))
              })
              /* an iframe that React replaces is a new element, a reload the load listener of the old one never sees */
              w.__loadObserver = new MutationObserver((records) => {
                for (const r of records)
                  r.addedNodes.forEach((n) => {
                    if (!(n instanceof Element)) return
                    const found = n.matches(sel) ? [n] : [...n.querySelectorAll(sel)]
                    found.forEach((el) => {
                      ;(el as Element & { __s4?: boolean }).__s4 = true
                      w.__loads = (w.__loads ?? 0) + 1
                    })
                  })
              })
              w.__loadObserver.observe(document.documentElement, { childList: true, subtree: true })
            })
          },
          createdBlobs: () =>
            page.evaluate(
              () =>
                (window as unknown as { __blobs?: { t: number; type: string; width: number; height: number }[] })
                  .__blobs ?? [],
            ),
          mountMessages: () =>
            page.evaluate(() => ({
              now: Math.round(performance.now()),
              events:
                (
                  window as unknown as {
                    __mountMsgs?: { events: { t: number; type: string; from: number; crop?: boolean }[] }
                  }
                ).__mountMsgs?.events ?? [],
            })),
          loads: () => page.evaluate(() => (window as unknown as { __loads?: number }).__loads ?? 0),
          async frameBox() {
            const el = await page.$('[data-testid="neutral-mount-viewport"]')
            const box = el ? await el.boundingBox() : null
            if (!box) throw new Error('the mount frame has no box on screen')
            return box
          },
          async zoom() {
            return (await this.frameBox()).width / FRAME.width
          },
          async zoomTo(percent) {
            const wantText = `${Math.round(percent * 100)}%`
            await page.click('button[aria-label="Zoom level"]')
            const input = await page.waitForSelector('[role="menu"] input[aria-label="Zoom level"]')
            await input!.click({ count: 3 })
            await page.keyboard.type(wantText)
            await page.keyboard.press('Enter')
            await page.waitForFunction(
              (t: string) => document.querySelector('button[aria-label="Zoom level"]')?.textContent?.trim() === t,
              { timeout: 60_000 },
              wantText,
            )
            await sleep(300)
          },
          async focusFrame() {
            /* after a deep zoom back to 100% the title can sit outside the window: Shift+1 fits the whole canvas first */
            await page.click('[data-frame-title]').catch(async () => {
              await page.keyboard.down('Shift')
              await page.keyboard.press('Digit1')
              await page.keyboard.up('Shift')
              await sleep(800)
              await page.click('[data-frame-title]')
            })
            await page.keyboard.down('Shift')
            await page.keyboard.press('Digit2')
            await page.keyboard.up('Shift')
            await sleep(800)
          },
          async tool(tool) {
            await page.keyboard.press('Escape')
            await page.keyboard.press(tool === 'hand' ? 'h' : 'v')
            await sleep(150)
          },
          async screenPoint(dpX, dpY) {
            const box = await this.frameBox()
            const z = box.width / FRAME.width
            return { x: box.x + dpX * z, y: box.y + dpY * z }
          },
          async centerOn(dpX, dpY, target) {
            const to = target ?? { x: opts.window.width / 2, y: opts.window.height / 2 }
            /* the wheel pans by an unknown factor: measure it on the first step, then correct */
            let k = 1
            for (let i = 0; i < 8; i++) {
              const at = await this.screenPoint(dpX, dpY)
              const dx = at.x - to.x
              const dy = at.y - to.y
              if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) return
              await page.mouse.move(opts.window.width / 2, opts.window.height / 2)
              await page.mouse.wheel({ deltaX: dx / k, deltaY: dy / k })
              await sleep(250)
              if (i === 0) {
                const after = await this.screenPoint(dpX, dpY)
                const moved = Math.abs(at.x - after.x) + Math.abs(at.y - after.y)
                const asked = Math.abs(dx) + Math.abs(dy)
                if (moved > 0.5) k = moved / asked
              }
            }
            const at = await this.screenPoint(dpX, dpY)
            if (Math.abs(at.x - to.x) > 3 || Math.abs(at.y - to.y) > 3)
              throw new Error(`could not centre dp (${dpX}, ${dpY}): it is at ${at.x},${at.y}, wanted ${to.x},${to.y}`)
          },
          async crop(index = 0) {
            const attr = await page.evaluate(
              (i: number) =>
                document
                  .querySelectorAll('[data-testid="neutral-extension-mount"]')
                  [i]?.getAttribute('data-mount-crop') ?? null,
              index,
            )
            return parseCropAttr(attr)
          },
          cropAttrs: () =>
            page.evaluate(() =>
              [...document.querySelectorAll('[data-testid="neutral-extension-mount"]')].map((el) =>
                el.getAttribute('data-mount-crop'),
              ),
            ),
          async waitCrop(zoom, timeoutMs = 15_000) {
            const deadline = Date.now() + timeoutMs
            for (;;) {
              const c = await this.crop()
              if (c && c.scale >= zoom - 1e-6) return c
              if (Date.now() > deadline)
                throw new Error(
                  `no crop at least as sharp as ${zoom} within ${timeoutMs} ms (now ${JSON.stringify(c)})`,
                )
              await sleep(100)
            }
          },
          async waitNoCrop(timeoutMs = 15_000) {
            const deadline = Date.now() + timeoutMs
            while ((await this.crop()) !== null) {
              if (Date.now() > deadline) throw new Error(`the crop did not clear within ${timeoutMs} ms`)
              await sleep(100)
            }
          },
          async shot(clip, scale = 1) {
            const png = Buffer.from(
              await page.screenshot({ clip: scale === 1 ? clip : { ...clip, scale }, optimizeForSpeed: true }),
            )
            const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
            return { data, width: info.width, height: info.height, channels: 4 }
          },
          async pause() {
            const label = await page.evaluate(
              () => document.querySelector('[data-testid="mount-playback-toggle"]')?.getAttribute('aria-label') ?? null,
            )
            if (label === null) throw new Error('no playback toggle: select the frame first')
            if (label === 'Pause') {
              await page.click('[data-testid="mount-playback-toggle"]')
              await page.waitForFunction(
                () =>
                  document.querySelector('[data-testid="mount-playback-toggle"]')?.getAttribute('aria-label') ===
                  'Play',
              )
            }
            await sleep(1200)
          },
          async exportPng(label) {
            const before = new Set(readdirSync(downloads))
            const clicked = await page.evaluate(() => {
              /* three buttons read "Export" (PDF, image, HTML): the image one is titled "Download the frame at the scale and format picked above" */
              const b = [...document.querySelectorAll('button')].find(
                (x) => x.textContent?.trim() === 'Export' && /download the frame/i.test(x.title),
              )
              if (!b) return false
              b.click()
              return true
            })
            if (!clicked)
              throw new Error('no Export button in the Inspector: is the frame selected and the Inspector open?')
            const deadline = Date.now() + 60_000
            for (;;) {
              const now = readdirSync(downloads).filter((f) => !before.has(f))
              const done = now.find((f) => f.endsWith('.png'))
              if (done && !now.some((f) => f.endsWith('.crdownload'))) {
                const file = path.join(downloads, `${label}.png`)
                const src = path.join(downloads, done)
                const bytes = readFileSync(src)
                rmSync(src)
                const meta = await sharp(bytes).metadata()
                await sharp(bytes).toFile(file)
                return { file, width: meta.width ?? 0, height: meta.height ?? 0 }
              }
              if (Date.now() > deadline)
                throw new Error(`the export did not download within 60 s (${now.join(', ') || 'no file'})`)
              await sleep(200)
            }
          },
          async gpuRssKb() {
            const pid = browser.process()?.pid
            return pid ? gpuRssOf(pid) : null
          },
        }
        await waitMountsReady(app, frames, Boolean(opts.constrainedWebKit))
        return await fn(app)
      } finally {
        await browser.close().catch(() => undefined)
      }
    })
  } finally {
    rmSync(downloads, { recursive: true, force: true })
  }
}

/** The mounts have booted when none shows its loading cover; a mount that never boots is the first finding. */
export async function waitMountsReady(app: App, frames: number, constrainedWebKit = false, timeoutMs = 120_000) {
  const { page } = app
  await page
    .waitForFunction(
      (n: number, constrained: boolean) =>
        (constrained || document.querySelectorAll('[data-testid="neutral-extension-mount"]').length >= n) &&
        document.querySelectorAll('[data-testid="mount-loading"]').length === 0,
      { timeout: timeoutMs },
      frames,
      constrainedWebKit,
    )
    .catch((e: unknown) => {
      throw new Error(
        `the mount did not become ready within ${timeoutMs} ms (upstream ${UPSTREAM}, path ${MOUNT_URL}): ${String(e)}`,
      )
    })
  if (!constrainedWebKit) {
    /* the DOM can look ready behind a static backdrop: count the mounts that said mount:ready, crop capable */
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const m = await app.mountMessages()
      const ready = new Set(m.events.filter((e) => e.type === 'mount:ready' && e.crop).map((e) => e.from))
      if (ready.size >= frames) break
      if (Date.now() > deadline)
        throw new Error(
          `only ${ready.size} of ${frames} mounts sent mount:ready with viewportCrop within ${timeoutMs} ms`,
        )
      await sleep(500)
    }
  }
  await sleep(2000)
}

/** the head the harness ran from, for the evidence */
export function headSha(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

export interface ItemResult {
  window: string
  pass: boolean
  values: Record<string, unknown>
  failures: string[]
}

export interface ItemSpec {
  item: number
  title: string
  rig?: Omit<RigOptions, 'window'>
  /** measure with the app open; push a failure message for each criterion that does not hold */
  measure(
    app: App,
    size: { width: number; height: number },
  ): Promise<{ values: Record<string, unknown>; failures: string[] }>
}

/** Run one item at every S4 window size, print the values as JSON, exit 1 on any failure. */
export async function runItem(spec: ItemSpec): Promise<void> {
  const results: ItemResult[] = []
  let chrome = 'unknown'
  const sizes = process.env.S4_ONLY_WINDOW ? [parseWindow(process.env.S4_ONLY_WINDOW)] : WINDOWS
  for (const size of sizes) {
    const name = `${size.width}x${size.height}`
    try {
      const r = await withMountApp({ ...spec.rig, window: size }, async (app) => {
        chrome = await app.browser.version()
        return spec.measure(app, size)
      })
      results.push({ window: name, pass: r.failures.length === 0, values: r.values, failures: r.failures })
    } catch (e) {
      console.error(e instanceof Error ? e.stack : e)
      results.push({
        window: name,
        pass: false,
        values: {},
        failures: [`threw: ${e instanceof Error ? e.message : String(e)}`],
      })
    }
  }
  const pass = results.length > 0 && results.every((r) => r.pass)
  console.log(
    JSON.stringify(
      {
        item: spec.item,
        title: spec.title,
        verdict: pass ? 'PASS' : 'FAIL',
        head: headSha(),
        chrome,
        deviceScaleFactor: DSF,
        upstream: UPSTREAM,
        mount: MOUNT_URL,
        results,
      },
      null,
      2,
    ),
  )
  process.exit(pass ? 0 : 1)
}
