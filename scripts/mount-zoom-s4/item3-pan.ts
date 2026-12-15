/* S4 item 3 (CHE-13190): pan for 2 s at 400%, 800% and 1600%.
 *
 *   npx tsx scripts/mount-zoom-s4/item3-pan.ts
 *
 * Starts at the frame's top, pans down by wheel for 2 s at about one window height per second (less when the
 * frame is shorter than that, so the frame's bottom stays below the window's bottom). Prints, per zoom:
 *   - loads: iframe load events during the pan (must be 0), and `/tile?` requests (must be 0)
 *   - a screenshot burst every 100 ms of the frame's visible part: `blankCellsMax` is the most 32 x 32 css px
 *     cells that are entirely the frame's background colour in any burst frame, `blankCellsAtRest` the same
 *     number in the settled picture at the start and at the end. The pass rule is
 *     blankCellsMax <= max(blankCellsAtRest): a pan never shows more empty frame than the mount shows
 *     when still. Set S4_BLANK_COLOR=#rrggbb to name the colour; the default is the frame viewport's own
 *     computed background, else white. */
import sharp from 'sharp'
import { blankCells, parseColor, planPan, summarize, type Rgb } from './lib.ts'
import { DSF, FRAME, runItem, sleep, type App } from './rig.ts'

const ZOOMS = [4, 8, 16]
const SECONDS = 2
const CELL_CSS_PX = 32
/** a screenshot of the frame costs 0.3 to 0.8 s at 1600% and DSF 2, so a 2 s pan holds only a few; fewer than this is not a measure */
const MIN_BURST = 10
const SAMPLE_MS = 100
const MAX_MEDIAN_GAP_MS = 200
const MIN_COVERAGE = 1
const MAX_SPAN_MS = 2 * SAMPLE_MS
const MIN_TRAVEL = 0.9
/* frameBox is in css px of the window; planned travel is design px at zoom: same px, so no factor */
const DSF_FREE = 1
/** screenshots at a quarter of DSF 2 (cells of 16 px for 32 css px): cheap enough to sample a pan several times */
const SHOT_SCALE = 0.25

async function backgroundColor(app: App): Promise<{ color: Rgb; source: string }> {
  const fromEnv = process.env.S4_BLANK_COLOR ? parseColor(process.env.S4_BLANK_COLOR) : null
  if (fromEnv) return { color: fromEnv, source: 'S4_BLANK_COLOR' }
  const css = await app.page.evaluate(() => {
    for (
      let el: Element | null = document.querySelector('[data-testid="neutral-mount-viewport"]');
      el;
      el = el.parentElement
    ) {
      const bg = getComputedStyle(el).backgroundColor
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg
    }
    return null
  })
  const parsed = css ? parseColor(css) : null
  return parsed ? { color: parsed, source: `computed ${css}` } : { color: [255, 255, 255], source: 'default white' }
}

void runItem({
  item: 3,
  title: 'pan 2 s at 400%, 800%, 1600%: no reload, no tile request, no blank frame area',
  async measure(app, size) {
    const failures: string[] = []
    const values: Record<string, unknown> = {}
    const bg = await backgroundColor(app)
    values.blankColor = bg
    await app.focusFrame()
    for (const zoom of ZOOMS) {
      const key = `${zoom * 100}%`
      await app.zoomTo(zoom)
      await app.waitCrop(zoom)
      const frameHeightPx = FRAME.height * zoom
      const plan = planPan(frameHeightPx, size.height, SECONDS)
      /* frame top at the window top, frame centred across */
      await app.centerOn(FRAME.width / 2, size.height / 2 / zoom, { x: size.width / 2, y: size.height / 2 })
      await sleep(1500)
      const clipOf = async () => {
        const box = await app.frameBox()
        const x0 = Math.max(0, box.x)
        const y0 = Math.max(0, box.y)
        const x1 = Math.min(size.width, box.x + box.width)
        const y1 = Math.min(size.height, box.y + box.height)
        return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
      }
      const cells = async () =>
        blankCells(await app.shot(await clipOf(), SHOT_SCALE), bg.color, CELL_CSS_PX * DSF * SHOT_SCALE)
      const atStart = await cells()
      app.clearTiles()
      await app.watchLoads()
      const burst: number[] = []
      const stamps: number[] = []
      /* the frame stays taller than the window and starts at its top, so its on-screen clip holds for the whole pan */
      const box = await clipOf()
      const boxTop0 = (await app.frameBox()).y
      const t0 = Date.now()
      let travelled = 0
      await app.page.mouse.move(size.width / 2, size.height / 2)
      /* wheel input and the 100 ms sampler run side by side, so a slow screenshot never throttles the camera motion */
      const wheel = async () => {
        while (Date.now() - t0 < SECONDS * 1000) {
          const dy = ((Date.now() - t0) / 1000) * plan.speed - travelled
          if (dy >= 1) {
            await app.page.mouse.wheel({ deltaY: dy })
            travelled += dy
          }
          await sleep(16)
        }
      }
      /* the compositor's own frames (Page.startScreencast), kept as PNG and read after the pan: a CDP screenshot costs
       * 0.8 to 1.3 s under load and could not sample at 100 ms, a screencast frame is delivered as it is drawn */
      const cdp = await app.page.createCDPSession()
      const frames: { at: number; png: Buffer }[] = []
      cdp.on('Page.screencastFrame', (f: { data: string; sessionId: number }) => {
        frames.push({ at: Date.now() - t0, png: Buffer.from(f.data, 'base64') })
        void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => undefined)
      })
      await cdp.send('Page.startScreencast', {
        format: 'png',
        maxWidth: size.width,
        maxHeight: size.height,
        everyNthFrame: 1,
      })
      await wheel()
      await cdp.send('Page.stopScreencast').catch(() => undefined)
      await cdp.detach().catch(() => undefined)
      /* sample every SAMPLE_MS: the first delivered frame at or after each mark */
      let mark = 0
      for (const f of frames) {
        if (f.at < mark) continue
        const { data, info } = await sharp(f.png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
        const k = info.width / size.width
        const x = Math.round(box.x * k)
        const y = Math.round(box.y * k)
        const w = Math.min(Math.round(box.width * k), info.width - x)
        const h = Math.min(Math.round(box.height * k), info.height - y)
        const region = Buffer.alloc(w * h * 4)
        for (let row = 0; row < h; row++)
          data.copy(region, row * w * 4, ((y + row) * info.width + x) * 4, ((y + row) * info.width + x + w) * 4)
        burst.push(blankCells({ data: region, width: w, height: h, channels: 4 }, bg.color, CELL_CSS_PX * k))
        stamps.push(f.at)
        mark = f.at + SAMPLE_MS
      }
      const boxTop1 = (await app.frameBox()).y
      await sleep(1500)
      const atEnd = await cells()
      const loads = await app.loads()
      const rest = Math.max(atStart, atEnd)
      /* coverage over the whole pan: fixed SAMPLE_MS slots from the first wheel to the last, and the longest span
       * with no compositor frame at all (the start and the end of the pan count as edges) */
      const arrivals = frames.map((f) => f.at).filter((t) => t >= 0 && t <= SECONDS * 1000)
      const slots = (SECONDS * 1000) / SAMPLE_MS
      const covered = new Set(arrivals.map((t) => Math.min(slots - 1, Math.floor(t / SAMPLE_MS)))).size
      const emptySlots = Array.from({ length: slots }, (_, i) => i).filter(
        (i) => !arrivals.some((t) => Math.min(slots - 1, Math.floor(t / SAMPLE_MS)) === i),
      )
      const edges = [0, ...arrivals, SECONDS * 1000]
      const longestSpan = Math.max(...edges.slice(1).map((t, i) => t - (edges[i] ?? 0)))
      const gaps = stamps.slice(1).map((t, i) => t - (stamps[i] ?? 0))
      const medianGap = gaps.length ? [...gaps].sort((x, y) => x - y)[Math.floor(gaps.length / 2)] : Infinity
      const maxGap = gaps.length ? Math.max(...gaps) : Infinity
      const planned = plan.speed * SECONDS
      const cameraMoved = Math.round(boxTop0 - boxTop1)
      const max = Math.max(...burst, 0)
      values[key] = {
        panSpeedCssPxPerSecond: Math.round(plan.speed),
        wheelDeltaSent: Math.round(travelled),
        loads,
        tileRequests: app.tiles.length,
        burstFrames: burst.length,
        sampleGapMs: { median: medianGap, max: maxGap },
        slotsCovered: `${covered}/${slots}`,
        emptySlots,
        longestFrameFreeSpanMs: longestSpan,
        compositorFrames: arrivals.length,
        plannedTravelCssPx: Math.round(planned),
        cameraMovedPx: cameraMoved,
        blankCellsMax: max,
        blankCellsAtRest: { start: atStart, end: atEnd },
        blankCells: summarize(burst),
      }
      if (plan.speed <= 0) failures.push(`${key}: the frame is not taller than the window, nothing to pan`)
      if (loads !== 0) failures.push(`${key}: iframe loaded ${loads} time(s) during the pan`)
      if (app.tiles.length !== 0) failures.push(`${key}: ${app.tiles.length} /tile? request(s) during the pan`)
      if (burst.length < MIN_BURST) failures.push(`${key}: only ${burst.length} burst screenshots in ${SECONDS} s`)
      if (covered < slots * MIN_COVERAGE)
        failures.push(
          `${key}: ${covered} of ${slots} ${SAMPLE_MS} ms slots had a compositor frame, wanted ${MIN_COVERAGE * 100}% (empty slots ${emptySlots.join(',')}: incomplete coverage)`,
        )
      if (longestSpan > MAX_SPAN_MS)
        failures.push(`${key}: ${longestSpan} ms without a compositor frame, wanted <= ${MAX_SPAN_MS} ms`)
      if (medianGap > MAX_MEDIAN_GAP_MS)
        failures.push(
          `${key}: sample cadence median ${medianGap} ms (max ${maxGap}), wanted <= ${MAX_MEDIAN_GAP_MS} ms`,
        )
      if (travelled < planned * MIN_TRAVEL)
        failures.push(`${key}: wheel travel ${Math.round(travelled)} of ${Math.round(planned)} planned`)
      if (cameraMoved < planned * MIN_TRAVEL * DSF_FREE)
        failures.push(`${key}: camera moved ${cameraMoved} px, planned ${Math.round(planned)}`)
      if (max > rest) failures.push(`${key}: blank cells ${max} in a burst frame, ${rest} at rest`)
      /* bring the frame back for the next zoom */
      await app.zoomTo(1)
      await app.focusFrame()
    }
    return { values, failures }
  },
})
