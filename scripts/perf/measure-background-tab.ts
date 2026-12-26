/* What an open canvas costs while its tab is in the background (RC-607, slice 1).
 *
 *   bun run build                       # once per checkout: the server serves dist/
 *   CHROME_PATH=/usr/bin/google-chrome npx tsx scripts/perf/measure-background-tab.ts --runs 3 [--hidden-marks 1,5,10]
 *
 * Starts a throwaway local doop (measure-local.ts) and a stand-in mount host, imports a fixture shaped like the slow
 * canvas, and opens it in its own headless Chrome with the background throttling a real browser applies (the flags
 * puppeteer adds to switch it off are removed). It measures a visible idle window, then puts the tab behind another
 * one, checks `document.visibilityState`, and measures the last minute before each mark; then one minute each while a
 * board and a mount screen are being edited, hidden and again visible. stdout is JSON; progress goes to stderr. Linux only (reads /proc).
 *
 * The stand-in mount page is not Compose: the numbers leave out the Skiko wasm heap, its WebGL context and whatever
 * the runtime itself runs. PostHog is off (no key). */
import { readdirSync, readFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { backgroundFixture, INTERACTIVE, startMountHost } from './background-tab-fixture.ts'
import { importCanvasExport } from './import-canvas-export.ts'
import { withLocalDoop } from './measure-local.ts'

const KINDS = ['renderer', 'browser', 'gpu', 'utility', 'server', 'serverChrome'] as const
type Kind = (typeof KINDS)[number]
type ByKind = Record<Kind, number>
/** timers, raf, requests, socketIn, socketOut; plus `GET <path>` and `socketIn <type>` to say which */
type Counts = Record<string, number>
export interface Sample {
  at: number
  visibility: string
  /** CPU seconds used so far */
  cpu: ByKind
  /** proportional set size, MiB */
  pss: ByKind
  jsHeap: number
  iframes: number
  mountPages: number
  webgl: number
  /** live intervals of all documents, by delay in ms */
  intervals: Record<string, number>
  /** totals so far */
  counts: Counts
}
export interface Measurement {
  name: string
  visibility: string
  seconds: number
  cpuPerMinute: ByKind
  perMinute: Counts
  end: Omit<Sample, 'cpu' | 'counts' | 'at' | 'visibility'>
}

const round = (n: number) => Math.round(n * 100) / 100

export function windowRates(start: Sample, end: Sample, name = ''): Measurement {
  const seconds = (end.at - start.at) / 1000
  const rate = <K extends string>(a: Record<K, number>, b: Record<K, number>) =>
    Object.fromEntries(
      Object.keys(b).map((k) => [k, round(((b[k as K] - (a[k as K] ?? 0)) * 60) / seconds)]),
    ) as Record<K, number>
  const { cpu, counts, at: _at, visibility, ...rest } = end
  return {
    name,
    visibility,
    seconds: round(seconds),
    cpuPerMinute: rate(start.cpu, cpu),
    perMinute: rate({ ...start.counts }, { ...counts }),
    end: rest,
  }
}

export function spread(values: number[]) {
  const s = [...values].sort((a, b) => a - b)
  return { min: s[0]!, median: s[Math.floor(s.length / 2)]!, max: s[s.length - 1]! }
}

/* ---- processes ---- */
const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return '' // the process ended between the listing and the read
  }
}

function processTree(roots: number[]): number[] {
  const children = new Map<number, number[]>()
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    const stat = read(`/proc/${name}/stat`)
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    children.set(parent, [...(children.get(parent) ?? []), Number(name)])
  }
  const all: number[] = []
  for (const queue = [...roots]; queue.length;) {
    const pid = queue.pop()!
    all.push(pid)
    queue.push(...(children.get(pid) ?? []))
  }
  return all
}

/** CPU and memory of our browser and of the server with the Chrome it renders with. A process that ends between
 *  two samples keeps the CPU it had used when last seen. */
function processMeter(serverRoots: number[]) {
  const used = new Map<number, { kind: Kind; seconds: number }>()
  return (browserPid?: number) => {
    const pss = Object.fromEntries(KINDS.map((k) => [k, 0])) as ByKind
    const add = (pid: number, kind: Kind) => {
      const stat = read(`/proc/${pid}/stat`)
      if (!stat) return
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      used.set(pid, { kind, seconds: (Number(fields[11]) + Number(fields[12])) / 100 }) // utime + stime, USER_HZ
      pss[kind] += Number(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0) / 1024
    }
    for (const pid of browserPid ? processTree([browserPid]) : []) {
      const type = /--type=([a-z-]+)/.exec(read(`/proc/${pid}/cmdline`))?.[1]
      add(pid, type === 'renderer' ? 'renderer' : type === 'gpu-process' ? 'gpu' : type ? 'utility' : 'browser')
    }
    for (const pid of processTree(serverRoots))
      add(pid, /chrom(e|ium)/.test(read(`/proc/${pid}/cmdline`).split('\0')[0]!) ? 'serverChrome' : 'server')
    const cpu = Object.fromEntries(KINDS.map((k) => [k, 0])) as ByKind
    for (const { kind, seconds } of used.values()) cpu[kind] += seconds
    for (const k of KINDS) pss[k] = round(pss[k])
    return { cpu, pss }
  }
}

/* ---- the page ---- */
/** @isolated - runs in every document before its own scripts */
function countInPage() {
  const w = window as unknown as Record<string, unknown>
  const state = { timers: 0, raf: 0, intervals: new Map<number, number>(), canvases: [] as WebGLRenderingContext[] }
  w.__background = state
  const { setTimeout: timeout, setInterval: every, clearInterval: stop, requestAnimationFrame: frame } = window
  const counted = (fn: TimerHandler, key: 'timers' | 'raf') =>
    typeof fn === 'function'
      ? (...args: unknown[]) => {
          state[key]++
          fn(...args)
        }
      : fn
  w.setTimeout = (fn: TimerHandler, ms?: number, ...args: unknown[]) => timeout(counted(fn, 'timers'), ms, ...args)
  w.setInterval = (fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    const id = every(counted(fn, 'timers'), ms, ...args)
    state.intervals.set(id, ms ?? 0)
    return id
  }
  w.clearInterval = w.clearTimeout = (id?: number) => {
    if (id !== undefined) state.intervals.delete(id)
    stop(id)
  }
  w.requestAnimationFrame = (fn: FrameRequestCallback) =>
    frame(counted(fn as () => void, 'raf') as FrameRequestCallback)
  const context = HTMLCanvasElement.prototype.getContext as (...args: unknown[]) => unknown
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
    const out = context.apply(this, args)
    if (out && String(args[0]).startsWith('webgl')) state.canvases.push(out as WebGLRenderingContext)
    return out
  } as typeof HTMLCanvasElement.prototype.getContext
}

async function watchPage(page: Page, counts: Counts) {
  const count = (key: string) => (counts[key] = (counts[key] ?? 0) + 1)
  page.on('request', (r) => {
    count('requests')
    count(`${r.method()} ${new URL(r.url()).pathname.replace(/\/(img|canvases|frames|assets)\/[^/]+/g, '/$1/*')}`)
  })
  const cdp = await page.createCDPSession()
  await cdp.send('Network.enable')
  const message = (way: string, payload: string) => {
    count(way)
    count(`${way} ${/"type":"([^"]+)"/.exec(payload)?.[1] ?? '?'}`)
  }
  cdp.on('Network.webSocketFrameReceived', (e) => message('socketIn', e.response.payloadData))
  cdp.on('Network.webSocketFrameSent', (e) => message('socketOut', e.response.payloadData))
  /* tsx names functions with a `__name` helper that does not exist in the page */
  await page.evaluateOnNewDocument('window.__name = (fn) => fn')
  await page.evaluateOnNewDocument(countInPage)
}

async function takeSample(
  browser: Browser,
  page: Page,
  meter: ReturnType<typeof processMeter>,
  counts: Counts,
): Promise<Sample> {
  const totals = { timers: 0, raf: 0, webgl: 0, intervals: {} as Record<string, number> }
  for (const frame of page.frames()) {
    const one = await frame
      .evaluate(() => {
        const s = (window as unknown as { __background?: Record<string, unknown> }).__background as
          { timers: number; raf: number; intervals: Map<number, number>; canvases: WebGLRenderingContext[] } | undefined
        if (!s) return null
        return {
          timers: s.timers,
          raf: s.raf,
          webgl: s.canvases.filter((c) => !c.isContextLost()).length,
          intervals: [...s.intervals.values()],
        }
      })
      .catch(() => null) // a frame that went away between the listing and the read
    if (!one) continue
    totals.timers += one.timers
    totals.raf += one.raf
    totals.webgl += one.webgl
    for (const ms of one.intervals) totals.intervals[ms] = (totals.intervals[ms] ?? 0) + 1
  }
  const dom = await page.evaluate(() => ({
    visibility: document.visibilityState,
    iframes: document.querySelectorAll('iframe').length,
    mountPages: document.querySelectorAll('iframe[data-mount-page]').length,
  }))
  const metrics = await page.metrics()
  return {
    at: Date.now(),
    ...dom,
    ...meter(browser.process()!.pid!),
    jsHeap: round((metrics.JSHeapUsedSize ?? 0) / 1024 / 1024),
    webgl: totals.webgl,
    intervals: totals.intervals,
    counts: { ...counts, timers: totals.timers, raf: totals.raf },
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const log = (message: string) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${message}`)

/** Waits until the canvas stops fetching mount pages (it boots them in turn to take their pictures). */
async function settle(host: { hits: () => number }, limitMs: number) {
  const deadline = Date.now() + limitMs
  for (let seen = -1; seen !== host.hits() && Date.now() < deadline;) {
    seen = host.hits()
    await sleep(30_000)
  }
  return Date.now() < deadline
}

/** An agent at work: the named frame rewritten every 5 s. */
async function editFrames(base: string, cookie: string, canvasId: string, name: string, ms: number) {
  const canvas = (await (await fetch(`${base}/api/canvases/${canvasId}`, { headers: { cookie } })).json()) as {
    frames: { id: string; name: string; html: string }[]
  }
  const target = canvas.frames.find((f) => f.name === name)!
  let edits = 0
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5000)) {
    const res = await fetch(`${base}/api/frames/${target.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie, origin: base },
      body: JSON.stringify({ html: `${target.html}<!-- edit ${++edits} -->` }),
    })
    if (!res.ok) throw new Error(`frame edit answered ${res.status}: ${(await res.text()).slice(0, 200)}`)
  }
  return edits
}

/** Shows the tab again and times what it takes to be usable: the room's state, then the mount pages it had. A tab
 *  that never left the room gets no new state, which reads as null. `minIframes` under the count before the return
 *  would mean the canvas was cleared on the way back. */
async function comeBack(page: Page, counts: Counts, mountPagesBefore: number) {
  const count = () =>
    page.evaluate(() => ({
      iframes: document.querySelectorAll('iframe').length,
      mountPages: document.querySelectorAll('iframe[data-mount-page]').length,
    }))
  const asleep = await count()
  const inits = counts['socketIn init'] ?? 0
  /* animation frames do not run in a hidden tab, so this starts with the first one painted on return */
  await page.evaluate(() => {
    const w = window as unknown as { __minIframes: number; __returned?: boolean }
    w.__minIframes = Number.POSITIVE_INFINITY
    const watch = () => {
      w.__minIframes = Math.min(w.__minIframes, document.querySelectorAll('iframe').length)
      /* a loop left running would be measured with the windows that follow */
      if (!w.__returned) requestAnimationFrame(watch)
    }
    requestAnimationFrame(watch)
  })
  const start = Date.now()
  await page.bringToFront()
  let stateMs: number | null = null
  let mountPagesMs: number | null = null
  while (Date.now() - start < 10_000 && (stateMs === null || mountPagesMs === null)) {
    if (stateMs === null && (counts['socketIn init'] ?? 0) > inits) stateMs = Date.now() - start
    if (mountPagesMs === null && (await count()).mountPages >= mountPagesBefore) mountPagesMs = Date.now() - start
    await sleep(10)
  }
  const minIframes = await page.evaluate(() => {
    const w = window as unknown as { __minIframes: number; __returned?: boolean }
    w.__returned = true
    return w.__minIframes
  })
  return { asleep, mountPagesBefore, stateMs, mountPagesMs, minIframes }
}

interface Options {
  visibleSeconds: number
  hiddenMarks: number[]
}

async function measureWindows(
  sample: () => Promise<Sample>,
  page: Page,
  behind: Page,
  counts: Counts,
  edit: (name: string, ms: number) => Promise<number>,
  { visibleSeconds, hiddenMarks }: Options,
) {
  const windows: Measurement[] = []
  const measure = async (name: string, ms: number, during?: () => Promise<unknown>) => {
    const start = await sample()
    await (during ? during() : sleep(ms))
    const end = await sample()
    if (start.visibility !== end.visibility) throw new Error(`${name}: visibility changed during the window`)
    windows.push(windowRates(start, end, name))
    log(`${name}: ${end.visibility}, renderer ${windows.at(-1)!.cpuPerMinute.renderer} CPU s/min`)
  }
  await measure('visible', visibleSeconds * 1000)
  const mountPagesBefore = windows[0]!.end.mountPages
  await behind.bringToFront()
  await sleep(1000)
  const state = await page.evaluate(() => document.visibilityState)
  if (state !== 'hidden') throw new Error(`the tab is still ${state}: it is not behind the other one`)
  const hiddenAt = Date.now()
  for (const mark of hiddenMarks) {
    await sleep(Math.max(0, hiddenAt + (mark - 1) * 60_000 - Date.now()))
    await measure(`hidden ${mark} min`, 60_000)
  }
  for (const name of ['Board 1', 'app screen 1'])
    await measure(`hidden, ${name} edited every 5 s`, 60_000, () => edit(name, 60_000))
  const returned = await comeBack(page, counts, mountPagesBefore)
  log(`return: ${JSON.stringify(returned)}`)
  await sleep(10_000)
  for (const name of ['Board 1', 'app screen 1'])
    await measure(`visible, ${name} edited every 5 s`, 60_000, () => edit(name, 60_000))
  return { windows, returned }
}

async function measureRun(options: Options) {
  const host = await startMountHost()
  process.env.MOUNT_UPSTREAM_URL = host.url
  try {
    return await withLocalDoop(async (base, cookie) => {
      /* the server is every child this process has before the browser starts */
      const serverRoots = processTree([process.pid]).filter((pid) => pid !== process.pid)
      const canvasId = await importCanvasExport(base, cookie, backgroundFixture(host.url))
      const meter = processMeter(serverRoots)
      const before = meter().cpu.server
      await sleep(60_000)
      const serverAlone = round(meter().cpu.server - before)
      const browser = await puppeteer.launch({
        executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
        headless: true,
        args: ['--disable-gpu'],
        ignoreDefaultArgs: [
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
        ],
      })
      try {
        const [name, ...value] = cookie.split('; ')[0]!.split('=')
        await browser.setCookie({ name: name!, value: value.join('='), domain: '127.0.0.1' })
        const behind = (await browser.pages())[0]!
        const page = await browser.newPage()
        await page.setViewport({ width: 1440, height: 900 })
        const counts: Counts = { requests: 0, socketIn: 0, socketOut: 0 }
        await watchPage(page, counts)
        await page.bringToFront()
        await page.goto(`${base}/c/${canvasId}`, { waitUntil: 'load' })
        await sleep(5000)
        await page.keyboard.down('Shift')
        await page.keyboard.press('Digit1')
        await page.keyboard.up('Shift')
        const settled = await settle(host, 300_000)
        await page.locator(`::-p-text(${INTERACTIVE})`).setTimeout(10_000).click()
        await sleep(15_000)
        log(`loaded; mount host answered ${host.hits()} requests, settled: ${settled}`)
        const sample = () => takeSample(browser, page, meter, counts)
        const renderer = async () => (await fetch(`${base}/healthz/renderer`)).json() as Promise<unknown>
        const rendersBefore = await renderer()
        const { windows, returned } = await measureWindows(
          sample,
          page,
          behind,
          counts,
          (name, ms) => editFrames(base, cookie, canvasId, name, ms),
          options,
        )
        return {
          serverAloneCpuPerMinute: serverAlone,
          settled,
          windows,
          returned,
          rendersBefore,
          rendersAfter: await renderer(),
          load: loadavg().map(round),
        }
      } finally {
        await browser.close()
      }
    })
  } finally {
    await host.close()
  }
}

/** Per window name, min/median/max of every number over the runs. */
function summarize(runs: { windows: Measurement[] }[]) {
  return runs[0]!.windows.map(({ name }) => {
    const rows = runs.map((r) => r.windows.find((w) => w.name === name)!)
    const over = (pick: (w: Measurement) => object) =>
      Object.fromEntries(
        [...new Set(rows.flatMap((w) => Object.keys(pick(w))))].map((k) => [
          k,
          spread(rows.map((w) => (pick(w) as Record<string, number>)[k] ?? 0)),
        ]),
      )
    return {
      name,
      cpuSecondsPerMinute: over((w) => w.cpuPerMinute),
      perMinute: over((w) => w.perMinute),
      pssMiB: over((w) => w.end.pss),
      page: over(({ end }) => ({
        jsHeapMiB: end.jsHeap,
        iframes: end.iframes,
        mountPages: end.mountPages,
        webgl: end.webgl,
      })),
      intervals: over((w) => w.end.intervals),
    }
  })
}

async function main() {
  const { values } = parseArgs({
    options: {
      runs: { type: 'string', default: '3' },
      'visible-seconds': { type: 'string', default: '60' },
      'hidden-marks': { type: 'string', default: '1,5,10' },
    },
  })
  const options = {
    visibleSeconds: Number(values['visible-seconds']),
    hiddenMarks: values['hidden-marks'].split(',').map(Number),
  }
  const runs = []
  for (let i = 0; i < Number(values.runs); i++) {
    log(`run ${i + 1} of ${values.runs}, load ${loadavg().map(round).join(' ')} on ${cpus().length} CPUs`)
    runs.push(await measureRun(options))
  }
  console.log(JSON.stringify({ summary: summarize(runs), runs }, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
