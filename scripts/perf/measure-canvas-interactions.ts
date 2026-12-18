/* 128-frame canvas interaction benchmark (CHE-12498, scope 3 of CHE-12494).
 *
 *   bun run build                                 # once per checkout: the server serves dist/
 *   npx tsx scripts/perf/measure-canvas-interactions.ts --runs 3 [--viewport 1920x1080] [--out result.json] [--screenshot fit-all.png]
 *   CHROME_PATH=/path/to/chrome ...               # optional: the one Chrome, before and after
 *
 * Target: a local doop (withLocalDoop) seeded with a synthetic canvas of 128 frames (16 x 8 grid of phone-sized
 * frames, no private content; `syntheticFrames`). Per run, one fresh browser, one page, and six interactions
 * driven through the real editor input path, each recorded as requestAnimationFrame deltas on the page's clock:
 *   open        navigation until every frame in view is rendered at fit-all, plus 500 ms of settle;
 *   pan         the pan half of `panZoomPath` (80 wheel events, 50 ms apart);
 *   zoom-in     Control + wheel up (40 events), from where the pan left the view;
 *   zoom-out    Control + wheel down (40 events), back to where zoom-in started;
 *   hero-focus  `N`, the editor's "zoom to next frame": a 700 ms camera glide to one frame (`flyTo` in Stage.tsx),
 *               HERO_FLIGHTS times, a 750 ms window each. The "hero" frame is the frame the camera flies to;
 *   prototype   Ctrl+Alt+Enter (Present), then PROTO_HOPS clicks on a `data-doop-on` element, each a 300 ms
 *               push-left transition between two live frames, over the 128-frame editor still mounted below.
 * fps = frames recorded / seconds recorded, summed over the interaction's windows. Pass = the median fps of the runs
 * is at least MIN_FPS for every interaction. The windows end on the page's clock; a few trailing idle frames
 * (the settle wait) are inside them, which flatters the number by a little. Same host, same Chrome, same flags before
 * and after: the numbers are relative. stdout is the JSON result, progress goes to stderr. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium, type Page } from 'playwright-core'
import { CHROME_FLAGS, launchOptions, median, parseViewport } from './measure-canvas-load.ts'
import {
  LONG_FRAME_MS,
  measureFitAllRendered,
  panZoomPath,
  percentile,
  summarizeGesture,
  type PathStep,
  type WheelEntry,
} from './measure-canvas-perf.ts'
import { withLocalDoop } from './measure-local.ts'

export const FRAME_COUNT = 128
/** the floor the issue sets: sustained frames per second, every interaction */
export const MIN_FPS = 30
export const INTERACTIONS = ['open', 'pan', 'zoom-in', 'zoom-out', 'hero-focus', 'prototype'] as const
export type InteractionName = (typeof INTERACTIONS)[number]

const COLUMNS = 16
const FRAME_W = 390
const FRAME_H = 844
const GAP = 80
const HERO_FLIGHTS = 6
const HERO_WINDOW_MS = 750 // the glide is 700 ms (DURATION in Stage.tsx's fly-to)
const PROTO_HOPS = 4
const PLAYER_OPEN_ATTEMPTS = 3
const PROTO_WINDOW_MAX_MS = 5000
const TICK_MS = 50
const TAIL_MS = 300 // wheel events still queued in the page when the last one is sent

export interface SyntheticFrame {
  name: string
  x: number
  y: number
  width: number
  height: number
  html: string
}

/** One frame of the fixture. Frame `i` links to `nextId` with a click and a push-left transition, so the prototype
 * player has somewhere to go; the markup is a small screen (header, gradient card, list) with no private content. */
export function syntheticFrame(i: number, nextId: string | undefined): SyntheticFrame {
  const col = i % COLUMNS
  const row = Math.floor(i / COLUMNS)
  const hue = (i * 37) % 360
  const rows = Array.from(
    { length: 8 },
    (_, k) =>
      `<li style="display:flex;justify-content:space-between;padding:14px 0;border-bottom:1px solid #eee"><span>Item ${i}.${k}</span><b>${(i * 31 + k * 17) % 997}</b></li>`,
  ).join('')
  const link = nextId
    ? ` data-doop-on="click" data-doop-action="navigate:${nextId}" data-doop-transition="push-left" data-doop-duration="300"`
    : ''
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><style>` +
    `body{margin:0;font:16px/1.4 system-ui,sans-serif;color:#111;background:#fff}` +
    `.hero{height:220px;background:linear-gradient(135deg,hsl(${hue} 80% 55%),hsl(${(hue + 60) % 360} 80% 45%));color:#fff;padding:24px;box-sizing:border-box;position:relative}` +
    `.hero h1{margin:0 0 8px;font-size:28px}ul{list-style:none;margin:0;padding:0 24px}` +
    `button{position:absolute;left:24px;bottom:20px;padding:12px 20px;border:0;border-radius:12px;background:#111;color:#fff;font:inherit}` +
    `</style></head><body><div class="hero"><h1>Screen ${i}</h1><p>Synthetic frame ${i} of ${FRAME_COUNT} for the canvas benchmark.</p><button${link}>Next</button></div>` +
    `<ul>${rows}</ul></body></html>`
  return {
    name: `Screen ${String(i).padStart(3, '0')}`,
    x: col * (FRAME_W + GAP),
    y: row * (FRAME_H + GAP),
    width: FRAME_W,
    height: FRAME_H,
    html,
  }
}

/** The whole fixture without links (ids are minted by the server); what `syntheticManifestSha256` hashes. */
export function syntheticFrames(): SyntheticFrame[] {
  return Array.from({ length: FRAME_COUNT }, (_, i) => syntheticFrame(i, undefined))
}

/** One value that names the fixture, the way the manifest of a private fixture does: geometry and html hashes. */
export function syntheticManifestSha256(): string {
  const list = syntheticFrames().map((f) => ({
    name: f.name,
    x: f.x,
    y: f.y,
    width: f.width,
    height: f.height,
    html: createHash('sha256').update(f.html).digest('hex'),
  }))
  return createHash('sha256').update(JSON.stringify(list)).digest('hex')
}

export interface ViewportSample {
  x: number
  y: number
  zoom: number
}

export interface Segment {
  frames: number[]
  ms: number
  t0?: number
  t1?: number
  wheels?: WheelEntry[]
  startVp?: ViewportSample | null
  endVp?: ViewportSample | null
  maxPanPx?: number
}

export interface InteractionResult {
  name: string
  fps: number
  frameCount: number
  seconds: number
  p50: number
  p95: number
  worstMs: number
  longFrames: number
  note: string
  verified?: boolean
}

const PEAK_SHARE = 0.8
const MIN_PAN_MOVE_PX = 100
const MIN_ZOOM_IN_RATIO = 1.05
const MAX_ZOOM_OUT_RATIO = 0.95

/** Check that a pan or zoom phase delivered its wheel events inside the recording window and moved the viewport. */
export function panZoomProblems(
  phase: 'pan' | 'zoom-in' | 'zoom-out',
  steps: PathStep[],
  seg: Pick<Segment, 'wheels' | 't0' | 't1' | 'startVp' | 'endVp' | 'maxPanPx'>,
): string[] {
  const problems: string[] = []
  const want = summarizeGesture(
    steps.map((s) => ({ t: s.atMs, ctrl: s.kind === 'zoom', dx: s.deltaX, dy: s.deltaY })),
    0,
    Number.POSITIVE_INFINITY,
  )
  const g = summarizeGesture(seg.wheels ?? [], seg.t0 ?? 0, seg.t1 ?? Number.POSITIVE_INFINITY)
  if (g.lateEvents > 0)
    problems.push(`${g.lateEvents} wheel events arrived after the window (up to ${Math.round(g.lateByMs)} ms late)`)

  if (phase === 'pan') {
    if (g.panEvents === 0) problems.push('no pan wheel events reached the page')
    else if (g.panNetDx !== want.panNetDx || g.panNetDy !== want.panNetDy)
      problems.push(
        `pan deltas received (${g.panNetDx}, ${g.panNetDy}) differ from script (${want.panNetDx}, ${want.panNetDy})`,
      )
    else if (g.panPeakDy < PEAK_SHARE * want.panPeakDy)
      problems.push(`pan wheel peak ${g.panPeakDy} fell below ${PEAK_SHARE * want.panPeakDy}`)
    if (g.zoomEvents > 0) problems.push(`unexpected ctrl+wheel events (${g.zoomEvents}) during pan`)
    if (!seg.startVp || !seg.endVp) problems.push('viewport CSS variables (--vx, --vy, --zoom) were missing')
    else if ((seg.maxPanPx ?? 0) < MIN_PAN_MOVE_PX)
      problems.push(`pan moved viewport only ${(seg.maxPanPx ?? 0).toFixed(1)} px (expected >= ${MIN_PAN_MOVE_PX} px)`)
  } else {
    if (g.zoomEvents === 0) problems.push(`no ${phase} wheel events reached the page with Control held`)
    else if (g.zoomNetDx !== want.zoomNetDx || g.zoomNetDy !== want.zoomNetDy)
      problems.push(
        `${phase} deltas received (${g.zoomNetDx}, ${g.zoomNetDy}) differ from script (${want.zoomNetDx}, ${want.zoomNetDy})`,
      )
    else if (g.zoomPeakDy < PEAK_SHARE * want.zoomPeakDy)
      problems.push(`${phase} wheel peak ${g.zoomPeakDy} fell below ${PEAK_SHARE * want.zoomPeakDy}`)
    if (g.panEvents > 0) problems.push(`unexpected non-Control wheel events (${g.panEvents}) during ${phase}`)
    if (!seg.startVp || !seg.endVp) problems.push('viewport CSS variables (--vx, --vy, --zoom) were missing')
    else if (phase === 'zoom-in' && !(seg.endVp.zoom > seg.startVp.zoom * MIN_ZOOM_IN_RATIO))
      problems.push(`zoom-in did not increase zoom (${seg.startVp.zoom.toFixed(3)} to ${seg.endVp.zoom.toFixed(3)})`)
    else if (phase === 'zoom-out' && !(seg.endVp.zoom < seg.startVp.zoom * MAX_ZOOM_OUT_RATIO))
      problems.push(`zoom-out did not decrease zoom (${seg.startVp.zoom.toFixed(3)} to ${seg.endVp.zoom.toFixed(3)})`)
  }
  return problems
}

/** Frames per second over the time the windows cover (not over the gaps between them), and the frame-time spread. */
export function summarizeSegments(segments: Segment[]) {
  const deltas = segments.flatMap((s) => s.frames)
  if (deltas.length === 0) throw new Error('no frames were recorded')
  const seconds = segments.reduce((sum, s) => sum + s.ms, 0) / 1000
  return {
    frameCount: deltas.length,
    seconds,
    fps: deltas.length / seconds,
    p50: percentile(deltas, 0.5),
    p95: percentile(deltas, 0.95),
    worstMs: Math.max(...deltas),
    longFrames: deltas.filter((d) => d > LONG_FRAME_MS).length,
  }
}

/** Pass when every named interaction was measured, verified, and holds `minFps`; missing or unverified fails. */
export function verdict(results: InteractionResult[], minFps = MIN_FPS) {
  const failing = INTERACTIONS.filter((n) => {
    const r = results.find((x) => x.name === n)
    return !r || r.verified === false || !(r.fps >= minFps)
  })
  return { pass: failing.length === 0, minFps, failing }
}

/** Recorder in the page: rAF deltas, wheel events, and viewport movement between `start()` and `stop()`. A string, not
 * a function: tsx's keepNames would inject a `__name` helper the page does not have. `start()` also runs at once. */
const RECORDER = `{
  const vp = () => {
    const stage = document.querySelector('.stage')
    const label = document.querySelector('[data-label-layer]')
    const ls = label && label.style.getPropertyValue('--vx') ? label.style : null
    const ss = stage && stage.style.getPropertyValue('--zoom') ? stage.style : null
    const cs = (el) => (el ? getComputedStyle(el) : null)
    const s = ls || cs(label) || ss || cs(stage)
    const zs = ls || ss || cs(label) || cs(stage) || cs(document.querySelector('[data-frame-surface]'))
    if (!s || !zs) return null
    const x = parseFloat(s.getPropertyValue('--vx'))
    const y = parseFloat(s.getPropertyValue('--vy'))
    const z = Number(zs.getPropertyValue('--zoom'))
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? { x, y, zoom: z } : null
  }
  const rec = { cur: null, last: performance.now() }
  window.__rec = rec
  addEventListener('wheel', (e) => {
    if (rec.cur) rec.cur.wheels.push({ t: performance.now(), ctrl: e.ctrlKey, dx: e.deltaX, dy: e.deltaY })
  }, { capture: true, passive: true })
  rec.start = () => {
    const now = performance.now()
    rec.last = now
    rec.cur = { frames: [], wheels: [], t0: now, startVp: vp(), maxPanPx: 0 }
  }
  rec.stop = () => {
    const c = rec.cur
    rec.cur = null
    if (!c) return null
    const now = performance.now()
    const endVp = vp()
    if (c.startVp && endVp) {
      c.maxPanPx = Math.max(c.maxPanPx, Math.hypot(endVp.x - c.startVp.x, endVp.y - c.startVp.y))
    }
    return { frames: c.frames, ms: now - c.t0, t0: c.t0, t1: now, wheels: c.wheels, startVp: c.startVp, endVp, maxPanPx: c.maxPanPx }
  }
  const tick = (now) => {
    if (rec.cur) {
      rec.cur.frames.push(now - rec.last)
      const v = vp()
      if (v && rec.cur.startVp) {
        rec.cur.maxPanPx = Math.max(rec.cur.maxPanPx, Math.hypot(v.x - rec.cur.startVp.x, v.y - rec.cur.startVp.y))
      }
    }
    rec.last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  rec.start()
}`

async function startRecording(page: Page) {
  await page.evaluate(() => (window as never as { __rec: { start(): void } }).__rec.start())
}

async function stopRecording(page: Page): Promise<Segment> {
  const seg = await page.evaluate(async () => {
    const r = (window as never as { __rec: { cur: { frames: number[] } | null; stop(): Segment | null } }).__rec
    if (r.cur && r.cur.frames.length === 0) {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }
    return r.stop()
  })
  if (!seg || seg.frames.length === 0) throw new Error('the page recorded no frames in the window')
  return seg
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Wheel events on the 50 ms schedule, sent without awaiting each (as measure-canvas-perf does), Control held for zoom. */
async function sendWheels(page: Page, steps: { deltaX: number; deltaY: number }[], ctrl: boolean) {
  const sent: Promise<unknown>[] = []
  if (ctrl) await page.keyboard.down('Control')
  const start = Date.now()
  for (const [k, s] of steps.entries()) {
    const wait = k * TICK_MS - (Date.now() - start)
    if (wait > 0) await sleep(wait)
    sent.push(page.mouse.wheel(s.deltaX, s.deltaY))
  }
  await Promise.all(sent)
  await sleep(TAIL_MS)
  if (ctrl) await page.keyboard.up('Control')
}

/** The player's current screen has loaded and shows its link; on a timeout the error says what the player shows. */
async function waitForLink(page: Page, timeout = 60_000) {
  try {
    await page.frameLocator('[data-proto-screen] iframe').first().locator('[data-doop-on]').first().waitFor({ timeout })
  } catch (e) {
    const shown = await page.evaluate(() => {
      const f = document.querySelector<HTMLIFrameElement>('[data-proto-screen] iframe')
      const doc = f?.srcdoc ?? ''
      return JSON.stringify({
        screens: document.querySelectorAll('[data-proto-screen]').length,
        srcdocBytes: doc.length,
        srcdocHasLink: doc.includes('data-doop-on'),
        srcdocHead: doc.slice(0, 200),
        bodyChars: f?.contentDocument?.body?.innerHTML.length ?? -1,
      })
    })
    throw new Error(
      `the prototype screen did not show its link: ${e instanceof Error ? e.message.split('\n')[0] : e}; player: ${shown}`,
      { cause: e },
    )
  }
}

async function readZoom(page: Page): Promise<number> {
  return page.evaluate(() => {
    const label = document.querySelector<HTMLElement>('[data-label-layer]')
    const z = label?.style.getPropertyValue('--zoom')
    if (z) return Number(z)
    const e = document.querySelector('[data-frame-surface]')
    return e ? Number(getComputedStyle(e).getPropertyValue('--zoom')) : Number.NaN
  })
}

function result(name: InteractionName, segments: Segment[], note: string, verified = true): InteractionResult {
  return { name, ...summarizeSegments(segments), note, verified }
}

/** Seed the canvas: frame i links to frame i + 1, so the frames are created from the last backwards to know the ids. */
export async function seedCanvas(base: string, cookie: string): Promise<string> {
  const call = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`POST ${path} answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
    return (await res.json()) as T
  }
  const { id } = await call<{ id: string }>('/api/canvases', { name: 'benchmark-128' })
  let nextId: string | undefined
  for (let i = FRAME_COUNT - 1; i >= 0; i--) {
    const f = syntheticFrame(i, nextId)
    nextId = (await call<{ id: string }>(`/api/canvases/${id}/frames`, f)).id
  }
  return id
}

function parseCookie(header: string, url: string) {
  return header
    .split(';')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => ({ name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1), url }))
}

async function oneRun(
  base: string,
  canvasId: string,
  cookie: string,
  viewport: { width: number; height: number },
  screenshot: string | undefined,
) {
  const browser = await chromium.launch(launchOptions())
  try {
    const context = await browser.newContext({ viewport })
    await context.addCookies(parseCookie(cookie, base))
    const page = await context.newPage()
    await page.addInitScript(RECORDER)
    const results: InteractionResult[] = []

    // open
    await page.goto(`${base}/c/${canvasId}`)
    await page.waitForSelector('[data-frame-surface]', { timeout: 120_000 })
    const fit = await measureFitAllRendered(page)
    await sleep(500)
    const open = await stopRecording(page)
    const surfaces = await page.locator('[data-frame-surface]').count()
    const iframesAtFit = await page.locator('iframe[data-doop-frame]').count()
    results.push(
      result(
        'open',
        [open],
        `all ${fit.framesInView} in-view frames rendered ${Math.round(fit.ms)} ms after navigation; ${surfaces} frame surfaces, ${iframesAtFit} live iframes at fit-all`,
      ),
    )
    if (screenshot) await page.screenshot({ path: screenshot })
    await sleep(2000)

    // pan, zoom-in, zoom-out: the same 10 s path measure-canvas-perf replays, one phase per window
    const path = panZoomPath(viewport)
    const pan = path.filter((s) => s.kind === 'pan')
    const zoomIn = path.filter((s) => s.kind === 'zoom' && s.deltaY < 0)
    const zoomOut = path.filter((s) => s.kind === 'zoom' && s.deltaY > 0)
    await page.mouse.move(viewport.width / 2, viewport.height / 2)
    const zoom0 = await readZoom(page)

    await startRecording(page)
    await sendWheels(page, pan, false)
    const segPan = await stopRecording(page)
    const panProblems = panZoomProblems('pan', pan, segPan)
    results.push(
      result(
        'pan',
        [segPan],
        `${pan.length} wheel events at ${TICK_MS} ms, max viewport move ${(segPan.maxPanPx ?? 0).toFixed(0)} px` +
          (panProblems.length ? `; INVALID: ${panProblems.join('; ')}` : ''),
        panProblems.length === 0,
      ),
    )
    await sleep(500)

    await startRecording(page)
    await sendWheels(page, zoomIn, true)
    const segIn = await stopRecording(page)
    const zoom1 = await readZoom(page)
    const zoomInProblems = panZoomProblems('zoom-in', zoomIn, segIn)
    results.push(
      result(
        'zoom-in',
        [segIn],
        `${zoomIn.length} wheel events, zoom ${zoom0.toFixed(3)} to ${zoom1.toFixed(3)}` +
          (zoomInProblems.length ? `; INVALID: ${zoomInProblems.join('; ')}` : ''),
        zoomInProblems.length === 0,
      ),
    )
    await sleep(500)

    await startRecording(page)
    await sendWheels(page, zoomOut, true)
    const segOut = await stopRecording(page)
    const zoom2 = await readZoom(page)
    const zoomOutProblems = panZoomProblems('zoom-out', zoomOut, segOut)
    results.push(
      result(
        'zoom-out',
        [segOut],
        `${zoomOut.length} wheel events, zoom ${zoom1.toFixed(3)} to ${zoom2.toFixed(3)}` +
          (zoomOutProblems.length ? `; INVALID: ${zoomOutProblems.join('; ')}` : ''),
        zoomOutProblems.length === 0,
      ),
    )
    await sleep(500)

    // hero focus: N flies the camera to the next frame
    await page.keyboard.press('Shift+Digit1')
    await sleep(1500)
    const hero: Segment[] = []
    for (let k = 0; k < HERO_FLIGHTS; k++) {
      await startRecording(page)
      await page.keyboard.press('n')
      await sleep(HERO_WINDOW_MS)
      hero.push(await stopRecording(page))
      await sleep(300)
    }
    const heroZoom = await readZoom(page)
    const heroMoved = hero.some(
      (s) => (s.maxPanPx ?? 0) > 1 || (!!s.startVp && !!s.endVp && Math.abs(s.endVp.zoom - s.startVp.zoom) > 1e-4),
    )
    results.push(
      result(
        'hero-focus',
        hero,
        `${HERO_FLIGHTS} flights of 700 ms, ending at zoom ${heroZoom.toFixed(3)}` +
          (heroMoved ? '' : '; INVALID: hero focus did not move viewport'),
        heroMoved,
      ),
    )

    // prototype: Present from the selected frame, then click through the links. A player whose first screen never shows
    // its link (the runtime's ready message lost) is closed and opened again, and the retries are reported.
    try {
      const screen = '[data-proto-screen]'
      let opened = 0
      for (; ; opened++) {
        await page.keyboard.press('Control+Alt+Enter')
        await page.waitForSelector('[data-prototype-player]', { timeout: 30_000 })
        try {
          await waitForLink(page, 20_000)
          break
        } catch (e) {
          if (opened === PLAYER_OPEN_ATTEMPTS - 1) throw e
          await page.keyboard.press('Escape')
          await page.waitForSelector('[data-prototype-player]', { state: 'detached', timeout: 10_000 })
        }
      }
      await sleep(500)
      const hops: Segment[] = []
      for (let k = 0; k < PROTO_HOPS; k++) {
        const from = await page.locator(screen).first().getAttribute('data-proto-screen')
        await startRecording(page)
        await page
          .frameLocator(`${screen} iframe`)
          .first()
          .locator('[data-doop-on]')
          .first()
          .dispatchEvent('click', undefined, { timeout: 10_000 })
        await page.waitForFunction(
          ([sel, prev]) => {
            const all = document.querySelectorAll(sel as string)
            return all.length === 1 && all[0]!.getAttribute('data-proto-screen') !== prev
          },
          [screen, from] as const,
          { timeout: PROTO_WINDOW_MAX_MS },
        )
        hops.push(await stopRecording(page))
        await waitForLink(page)
        await sleep(300)
      }
      results.push(
        result(
          'prototype',
          hops,
          `${PROTO_HOPS} push-left transitions of 300 ms, click to settled; player opened on attempt ${opened + 1}`,
        ),
      )
    } catch (err) {
      results.push({
        name: 'prototype',
        fps: 0,
        frameCount: 0,
        seconds: 0,
        p50: 0,
        p95: 0,
        worstMs: 0,
        longFrames: 0,
        note: `FAILED: ${err instanceof Error ? err.message : String(err)}`,
        verified: false,
      })
    }
    return { results, chrome: browser.version() }
  } finally {
    await browser.close()
  }
}

/** Median of each interaction's numbers across runs; the notes come from the last run. */
export function aggregateInteractions(runs: InteractionResult[][]): InteractionResult[] {
  return INTERACTIONS.flatMap((name) => {
    const all = runs.map((r) => r.find((x) => x.name === name)).filter((x): x is InteractionResult => !!x)
    if (all.length === 0) return []
    const m = (k: 'fps' | 'frameCount' | 'seconds' | 'p50' | 'p95' | 'worstMs' | 'longFrames') =>
      median(all.map((x) => x[k]))
    return [
      {
        name,
        fps: m('fps'),
        frameCount: m('frameCount'),
        seconds: m('seconds'),
        p50: m('p50'),
        p95: m('p95'),
        worstMs: m('worstMs'),
        longFrames: m('longFrames'),
        note: all[all.length - 1]!.note,
        verified: all.every((x) => x.verified !== false),
      },
    ]
  })
}

async function main() {
  const { values } = parseArgs({
    options: {
      runs: { type: 'string', default: '3' },
      viewport: { type: 'string', default: '1920x1080' },
      out: { type: 'string' },
      screenshot: { type: 'string' },
    },
  })
  const viewport = parseViewport(values.viewport)
  const runs = Number(values.runs)
  const measured = await withLocalDoop(async (base, cookie) => {
    const canvasId = await seedCanvas(base, cookie)
    const perRun: InteractionResult[][] = []
    let chrome = ''
    for (let i = 0; i < runs; i++) {
      console.error(`run ${i + 1}/${runs} ...`)
      const r = await oneRun(base, canvasId, cookie, viewport, i === 0 ? values.screenshot : undefined)
      chrome = r.chrome
      perRun.push(r.results)
      for (const x of r.results)
        console.error(
          `  ${x.name}: ${x.fps.toFixed(1)} fps, p95 ${x.p95.toFixed(1)} ms, worst ${x.worstMs.toFixed(0)} ms`,
        )
    }
    return { chrome, perRun }
  })
  const medians = aggregateInteractions(measured.perRun)
  const output = {
    meta: {
      chrome: measured.chrome,
      flags: CHROME_FLAGS,
      headless: true,
      viewport: `${viewport.width}x${viewport.height}`,
      command: `npx tsx scripts/perf/measure-canvas-interactions.ts ${process.argv.slice(2).join(' ')}`,
      frames: FRAME_COUNT,
      fixtureSha256: syntheticManifestSha256(),
      doopSha: execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(),
      host: hostname(),
      node: process.version,
      at: new Date().toISOString(),
    },
    verdict: verdict(medians),
    median: medians,
    runs: measured.perRun,
  }
  const json = JSON.stringify(output, null, 2)
  if (values.out) writeFileSync(values.out, json)
  console.log(json)
  if (!output.verdict.pass) process.exitCode = 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
