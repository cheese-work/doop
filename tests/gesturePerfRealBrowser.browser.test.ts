import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { journeyFrames, settled } from './mountOverview'

/* RC-318: does collecting cost the canvas anything? The same scripted zoom in, zoom out and pan on the real SA004
   journey (5, 17, 25 screens), cold (a fresh page) then warm (the same page again), measured by a frame sampler of its
   own in three modes: `base` (a checkout without the collector), `off` (this build, collection off) and `on` (this
   build, `doopGesturePerf.enable()`). In `on` the run also keeps the collector's readout. Needs the env of
   mountOverviewRealBrowser.test.ts plus DOOP_RC318_MODE; DOOP_RC318_REPORT names the JSON-lines output. */
const UPSTREAM = process.env.DOOP_RC290_MOUNT_UPSTREAM?.trim()
const BRANCH = process.env.DOOP_RC290_MOUNT_BRANCH?.trim()
const MODE = process.env.DOOP_RC318_MODE?.trim()
const RUN = !!MODE && !!UPSTREAM && !!BRANCH && !!findBrowserPath()

const HOME = { x: 1422, y: 0, width: 411, height: 826 }
const FRAME_MS = 1000 / 60
type View = { x: number; y: number; zoom: number }

function stats(gaps: number[]) {
  const xs = [...gaps].sort((a, b) => a - b)
  const at = (p: number) => Math.round((xs[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? 0) * 10) / 10
  return {
    n: xs.length,
    p50: at(0.5),
    p95: at(0.95),
    stalls: gaps.filter((g) => g > 50).length,
    dropped: gaps.reduce((s, g) => s + Math.max(0, Math.round(g / FRAME_MS) - 1), 0),
  }
}

/** One camera per animation frame, plus 200 ms at rest (the collector's settle window); the frame intervals. */
function play(page: Page, views: View[]): Promise<number[]> {
  return page.evaluate(
    (views) =>
      new Promise<number[]>((resolve) => {
        const gaps: number[] = []
        let last = performance.now()
        let i = 0
        let restUntil = 0
        const tick = () => {
          const now = performance.now()
          gaps.push(now - last)
          last = now
          const v = views[i++]
          if (v) window.canvasPageHarness.setViewport(v.x, v.y, v.zoom)
          else if (!restUntil) restUntil = now + 200
          if (restUntil && now >= restUntil) return resolve(gaps.slice(1))
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    views,
  )
}

describe.skipIf(!RUN)('RC-318 collector overhead on the real SA004 journey', () => {
  const pages = pagePerTest()

  for (const count of [5, 17, 25]) {
    it(`${count} screens, mode ${MODE}: zoom in, zoom out and pan, cold then warm`, async () => {
      const page: Page = await pages.open()
      page.setDefaultTimeout(30_000)
      await page.setViewport({ width: 1440, height: 900 })
      await prepareCanvasPage(page, {}, {}, UPSTREAM)
      await showCanvasPage(
        page,
        journeyFrames(count, (s) => `/api/mounts/apps/sa004/${BRANCH}/?screen=Sa004${s}`),
      )
      if (MODE === 'on') await page.evaluate(() => window.doopGesturePerf!.enable())
      const opening = await page.evaluate(() => window.canvasPageHarness.viewport())
      const stage = await page.evaluate(() => {
        const el = document.querySelector('.stage')!
        return { width: el.clientWidth, height: el.clientHeight }
      })
      await settled(page, 120_000, ['picture', 'live'])
      const at = (zoom: number): View => ({
        x: stage.width / 2 - (HOME.x + HOME.width / 2) * zoom,
        y: stage.height / 2 - (HOME.y + HOME.height / 2) * zoom,
        zoom,
      })
      const ramp = (from: number, to: number) =>
        Array.from({ length: 30 }, (_, i) => at(from * (to / from) ** ((i + 1) / 30)))
      const pan = (zoom: number) =>
        Array.from({ length: 60 }, (_, i) => ({ ...at(zoom), x: at(zoom).x - 12 * (i < 30 ? i + 1 : 60 - i) }))
      const levels = [opening.zoom, 0.4, 1, 4]
      const pass = async () => {
        await page.evaluate((v) => window.canvasPageHarness.setViewport(v.x, v.y, v.zoom), at(opening.zoom))
        await new Promise((r) => setTimeout(r, 1_500))
        const out: Record<string, ReturnType<typeof stats>> = {}
        const run = async (name: string, views: View[]) => {
          out[name] = stats(await play(page, views))
          /* culling boots and drops pages once the camera rests: the same wait in every mode */
          await new Promise((r) => setTimeout(r, 1_500))
        }
        for (let i = 0; i < 3; i++) {
          await run(`pan ${Math.round(levels[i]! * 100)}%`, pan(levels[i]!))
          await run(`zoom in to ${Math.round(levels[i + 1]! * 100)}%`, ramp(levels[i]!, levels[i + 1]!))
        }
        await run('pan 400%', pan(4))
        for (let i = 3; i > 0; i--)
          await run(`zoom out to ${Math.round(levels[i - 1]! * 100)}%`, ramp(levels[i]!, levels[i - 1]!))
        return out
      }
      const cold = await pass()
      const warm = await pass()
      const readout = MODE === 'on' ? await page.evaluate(() => window.doopGesturePerf!.summary()) : null
      const report = { rev: process.env.DOOP_RC318_REV ?? '', mode: MODE, count, cold, warm, readout }
      if (process.env.DOOP_RC318_REPORT) appendFileSync(process.env.DOOP_RC318_REPORT, `${JSON.stringify(report)}\n`)
      if (MODE === 'on') expect(readout!.rows.length).toBeGreaterThan(0)
    }, 600_000)
  }
})
