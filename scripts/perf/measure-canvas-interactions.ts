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
import { LONG_FRAME_MS, measureFitAllRendered, panZoomPath, percentile } from './measure-canvas-perf.ts'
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

export interface Segment {
  frames: number[]
  ms: number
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

/** Pass when every named interaction was measured and holds `minFps`; an interaction that is missing is a failure. */
export function verdict(results: InteractionResult[], minFps = MIN_FPS) {
  const failing = INTERACTIONS.filter((n) => {
    const r = results.find((x) => x.name === n)
    return !r || !(r.fps >= minFps)
  })
  return { pass: failing.length === 0, minFps, failing }
}

/** Recorder in the page: rAF deltas between `start()` and `stop()`. A string, not a function: tsx's keepNames would
 * inject a `__name` helper the page does not have. `start()` also runs at once, for the open window. */
const RECORDER = `{
  const rec = { cur: null, last: performance.now() }
  window.__rec = rec
  rec.start = () => { rec.last = performance.now(); rec.cur = { frames: [], t0: rec.last } }
  rec.stop = () => { const c = rec.cur; rec.cur = null; return c ? { frames: c.frames, ms: performance.now() - c.t0 } : null }
  const tick = (now) => { if (rec.cur) rec.cur.frames.push(now - rec.last); rec.last = now; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  rec.start()
}`

async function startRecording(page: Page) {
  await page.evaluate(() => (window as never as { __rec: { start(): void } }).__rec.start())
}

async function stopRecording(page: Page): Promise<Segment> {
  const seg = await page.evaluate(() => (window as never as { __rec: { stop(): Segment | null } }).__rec.stop())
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
    const e = document.querySelector('[data-frame-surface]')
    return e ? Number(getComputedStyle(e).getPropertyValue('--zoom')) : Number.NaN
  })
}

function result(name: InteractionName, segments: Segment[], note: string): InteractionResult {
  return { name, ...summarizeSegments(segments), note }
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
    results.push(result('pan', [await stopRecording(page)], `${pan.length} wheel events at ${TICK_MS} ms`))
    await sleep(500)

    await startRecording(page)
    await sendWheels(page, zoomIn, true)
    const segIn = await stopRecording(page)
    const zoom1 = await readZoom(page)
    results.push(
      result('zoom-in', [segIn], `${zoomIn.length} wheel events, zoom ${zoom0.toFixed(3)} to ${zoom1.toFixed(3)}`),
    )
    await sleep(500)

    await startRecording(page)
    await sendWheels(page, zoomOut, true)
    const segOut = await stopRecording(page)
    const zoom2 = await readZoom(page)
    results.push(
      result('zoom-out', [segOut], `${zoomOut.length} wheel events, zoom ${zoom1.toFixed(3)} to ${zoom2.toFixed(3)}`),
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
    results.push(result('hero-focus', hero, `${HERO_FLIGHTS} flights of 700 ms, ending at zoom ${heroZoom.toFixed(3)}`))

    // prototype: Present from the selected frame, then click through the links. A player whose first screen never shows
    // its link (the runtime's ready message lost) is closed and opened again, and the retries are reported.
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
      const r = await oneRun(base, canvasId, cookie, viewport, i === runs - 1 ? values.screenshot : undefined)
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
