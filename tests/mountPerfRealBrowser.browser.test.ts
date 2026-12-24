import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { clientGpuLauncher } from './clientGpu'
import { clickMount, focus, journeyFrames, settled, surfaces } from './mountOverview'

/* RC-290 performance parity on the real SA004 Compose build (Cheese: no regression while zooming and panning). The same
   gestures run on any checkout, so a base and a head can be compared on one machine, browser and build: zoom in and out
   through 12%, 40%, 100% and 400%, a pan at each level, each followed by the settle window where culling boots or drops
   pages, measured as frame intervals (requestAnimationFrame) with nothing else sampling the page. Each case runs its
   gestures twice: cold (a new browser context, nothing cached) and warm (the same page again). Needs the env of
   mountOverviewRealBrowser.browser.test.ts plus DOOP_RC290_PERF; DOOP_RC290_REPORT names the JSON-lines output. The
   browser draws on the CPU; DOOP_RC290_CLIENT_GPU=1 (macOS only) measures on the Mac's own GPU instead. */
const UPSTREAM = process.env.DOOP_RC290_MOUNT_UPSTREAM?.trim()
const BRANCH = process.env.DOOP_RC290_MOUNT_BRANCH?.trim()
const RUN = !!process.env.DOOP_RC290_PERF && !!UPSTREAM && !!BRANCH && !!findBrowserPath()
const CLIENT_GPU = clientGpuLauncher()

const HOME = { x: 1422, y: 0, width: 411, height: 826 }
const FRAME_MS = 1000 / 60
const STEPS = 30
const SETTLE_MS = 1_500

type View = { x: number; y: number; zoom: number }
type Stats = { n: number; p50: number; p95: number; max: number; dropped: number; long50: number; stall100: number }

function stats(gaps: number[]): Stats {
  const xs = [...gaps].sort((a, b) => a - b)
  const at = (p: number) => Math.round((xs[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0) * 10) / 10
  return {
    n: xs.length,
    p50: at(0.5),
    p95: at(0.95),
    max: Math.round(xs.at(-1) ?? 0),
    dropped: gaps.reduce((s, g) => s + Math.max(0, Math.round(g / FRAME_MS) - 1), 0),
    long50: gaps.filter((g) => g > 50).length,
    stall100: gaps.filter((g) => g > 100).length,
  }
}

/** Apply one camera per animation frame and hand back the frame intervals. */
function play(page: Page, views: View[]): Promise<number[]> {
  return page.evaluate(
    (views) =>
      new Promise<number[]>((resolve) => {
        const gaps: number[] = []
        let last = performance.now()
        let i = 0
        const tick = () => {
          const now = performance.now()
          gaps.push(now - last)
          last = now
          const v = views[i++]
          if (!v) return resolve(gaps.slice(1))
          window.canvasPageHarness.setViewport(v.x, v.y, v.zoom)
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    views,
  )
}

/** Frame intervals while nothing is driven: what culling's boots and drops cost after a gesture. */
function idle(page: Page, ms: number): Promise<number[]> {
  return page.evaluate(
    (ms) =>
      new Promise<number[]>((resolve) => {
        const gaps: number[] = []
        const end = performance.now() + ms
        let last = performance.now()
        const tick = () => {
          const now = performance.now()
          gaps.push(now - last)
          last = now
          if (now < end) requestAnimationFrame(tick)
          else resolve(gaps.slice(1))
        }
        requestAnimationFrame(tick)
      }),
    ms,
  )
}

describe.skipIf(!RUN)('RC-290 perf: zoom and pan the real SA004 journey', () => {
  const pages = pagePerTest({ launch: CLIENT_GPU })

  for (const count of [5, 17, 25]) {
    it(`${count} frames: frame times through 12%, 40%, 100%, 400% and back, cold then warm`, async () => {
      const page: Page = await pages.open()
      page.setDefaultTimeout(30_000)
      await page.setViewport({ width: 1440, height: 900 })
      const lost: string[] = []
      page.on('console', (m) => {
        if (/too many active webgl contexts|context lost|contextlost/i.test(m.text())) lost.push(m.text())
      })
      await prepareCanvasPage(page, {}, {}, UPSTREAM)
      /* what draws the numbers below: a client-GPU run that fell back to software must not pass for one */
      const renderer = await page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2')
        const info = gl?.getExtension('WEBGL_debug_renderer_info')
        return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'no WebGL2'
      })
      if (CLIENT_GPU) expect(renderer).not.toMatch(/swiftshader|llvmpipe|software|no WebGL2/i)
      const t0 = Date.now()
      await showCanvasPage(
        page,
        journeyFrames(count, (s) => `/api/mounts/apps/sa004/${BRANCH}/?screen=Sa004${s}`),
      )
      const opening = await page.evaluate(() => window.canvasPageHarness.viewport())
      const stage = await page.evaluate(() => {
        const el = document.querySelector('.stage')!
        return { width: el.clientWidth, height: el.clientHeight }
      })
      /* first usable preview: every frame on screen shows its picture or its live page (null: not within 120 s) */
      const firstPreviewMs = await settled(page, 120_000, ['picture', 'live']).then(
        () => Date.now() - t0,
        () => null,
      )
      const at = (zoom: number): View => ({
        x: stage.width / 2 - (HOME.x + HOME.width / 2) * zoom,
        y: stage.height / 2 - (HOME.y + HOME.height / 2) * zoom,
        zoom,
      })
      const ramp = (from: number, to: number) =>
        Array.from({ length: STEPS }, (_, i) => at(from * (to / from) ** ((i + 1) / STEPS)))
      const panAt = (zoom: number) => {
        const v = at(zoom)
        return [
          ...Array.from({ length: 45 }, (_, i) => ({ ...v, x: v.x - 12 * (i + 1) })),
          ...Array.from({ length: 45 }, (_, i) => ({ ...v, x: v.x - 12 * (44 - i) })),
        ]
      }
      const blanks = async () => (await surfaces(page)).filter((x) => x.state === 'blank').length
      const levels = [opening.zoom, 0.4, 1, 4]

      async function pass() {
        const out: Record<string, { move: Stats; settle: Stats; blanksAfter: number }> = {}
        const run = async (name: string, views: View[]) => {
          const move = stats(await play(page, views))
          const settle = stats(await idle(page, SETTLE_MS))
          out[name] = { move, settle, blanksAfter: await blanks() }
        }
        await page.evaluate((v) => window.canvasPageHarness.setViewport(v.x, v.y, v.zoom), at(opening.zoom))
        await idle(page, SETTLE_MS)
        for (let i = 0; i < levels.length - 1; i++) {
          await run(`pan ${Math.round(levels[i]! * 100)}%`, panAt(levels[i]!))
          await run(
            `zoom in ${Math.round(levels[i]! * 100)}→${Math.round(levels[i + 1]! * 100)}%`,
            ramp(levels[i]!, levels[i + 1]!),
          )
        }
        await run('pan 400%', panAt(4))
        for (let i = levels.length - 1; i > 0; i--)
          await run(
            `zoom out ${Math.round(levels[i]! * 100)}→${Math.round(levels[i - 1]! * 100)}%`,
            ramp(levels[i]!, levels[i - 1]!),
          )
        const all = (k: 'move' | 'settle') => Object.values(out).map((g) => g[k])
        return {
          gestures: out,
          total: {
            moveDropped: all('move').reduce((s, x) => s + x.dropped, 0),
            moveStalls: all('move').reduce((s, x) => s + x.stall100, 0),
            settleDropped: all('settle').reduce((s, x) => s + x.dropped, 0),
            settleStalls: all('settle').reduce((s, x) => s + x.stall100, 0),
            worstMoveP95: Math.max(...all('move').map((x) => x.p95)),
            blanksAfter: Object.values(out).reduce((s, g) => s + g.blanksAfter, 0),
          },
        }
      }

      const cold = await pass()
      const warm = await pass()
      /* live interaction: the focused screen at 40% goes live, then a tap picks it and a layer inside it */
      await focus(page, 'Home', 0.4)
      const t40 = Date.now()
      await clickMount(page, 'Home') // RC-301: only the focused screen is live
      const liveMs = await page
        .waitForFunction(() => window.canvasPageHarness.readyMounts().includes('Home'), { timeout: 60_000 })
        .then(
          () => Date.now() - t40,
          () => null,
        )
      const b = (await (await page.$('[data-mount-surface="Home"]'))!.boundingBox())!
      const tap = Date.now()
      await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.45)
      const tapMs = await page
        .waitForFunction(() => window.canvasPageHarness.selectedFrameId() === 'Home', { timeout: 5_000 })
        .then(
          () => Date.now() - tap,
          () => null,
        )
      const layerMs = await page
        .waitForFunction(() => !!window.canvasPageHarness.mountSelection('Home'), { timeout: 5_000 })
        .then(
          () => Date.now() - tap,
          () => null,
        )
      const report = {
        rev: process.env.DOOP_RC290_REV ?? '',
        count,
        renderer,
        openingZoom: Math.round(opening.zoom * 1000) / 1000,
        firstPreviewMs,
        liveMs,
        tapMs,
        layerMs,
        lostContexts: lost.length,
        cold,
        warm,
      }
      if (process.env.DOOP_RC290_REPORT) appendFileSync(process.env.DOOP_RC290_REPORT, `${JSON.stringify(report)}\n`)
      expect(lost).toEqual([])
    }, 600_000)
  }
})
