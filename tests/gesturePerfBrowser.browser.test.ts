import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { Page } from 'puppeteer-core'
import { mountMarkerHtml } from '../shared/mountApps'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

/* RC-318 on the real canvas page: by default each gesture lands in its own row with the build, band and counts. */
const mountPath = '/api/mounts/apps/perf/main/'
const frames = [0, 500, 1000, 3000].map((x, i) =>
  canvasFrame({ id: `f${i}`, name: `Screen ${i}`, x, y: 0, width: 390, height: 844 }),
)

type Row = { gesture: string; zoomBand: string; visible: number; live: number; frames: number; build: string }
const rows = (page: Page) => page.evaluate(() => window.doopGesturePerf!.summary().rows) as Promise<Row[]>
/** Settles past the gesture's rest window. */
const rest = (page: Page) => page.evaluate(() => new Promise((r) => setTimeout(r, 400)))
/** Moves the camera to each view in turn, one per animation frame. */
const play = (page: Page, views: { x: number; y: number; zoom: number }[]) =>
  page.evaluate(
    (views) =>
      new Promise<void>((resolve) => {
        let i = 0
        const tick = () => {
          const v = views[i++]
          if (!v) return resolve()
          window.canvasPageHarness.setViewport(v.x, v.y, v.zoom)
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    views,
  )
const ramp = (from: number, to: number) =>
  Array.from({ length: 20 }, (_, i) => ({ x: 0, y: 0, zoom: from + ((to - from) * (i + 1)) / 20 }))

describe.skipIf(!findBrowserPath())('RC-318 gesture perf on the canvas page', () => {
  const pages = pagePerTest()
  let page: Page

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(20_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(
      page,
      { '/api/version': { version: '0.0.0', build: 'test', commit: 'c0ffee00', label: '0.0.0-test' } },
      { [mountPath]: readFileSync('tests/fixtures/neutralMountPage.html', 'utf8') },
    )
    await showCanvasPage(page, frames)
    await page.evaluate(() => window.canvasPageHarness.setViewport(0, 0, 1))
    await rest(page)
    await page.evaluate(() => window.doopGesturePerf!.reset())
  })

  /* the file's pages share one browser context, so one test's setting would carry into the next */
  afterEach(async () => {
    if (!page.isClosed()) await page.evaluate(() => localStorage.removeItem('doop:gesture-perf'))
  })

  it('reports a pictureless screen, its first picture and its first frame', async () => {
    const sample = (kind: string, metric: string) =>
      page.waitForRequest((request) => {
        if (new URL(request.url()).pathname !== '/api/performance' || !request.postData()) return false
        const body = JSON.parse(request.postData()!)
        return body.kind === kind && body.rows[metric] > 0
      })
    const grey = sample('load', 'grey')
    const picture = sample('load', 'firstPictureMs')
    const paint = sample('screen', 'firstFrameMs')
    await page.evaluate((frame) => window.canvasPageHarness.seed([frame]), {
      ...frames[0]!,
      html: mountMarkerHtml(`${mountPath}?screen=Home`),
    })
    await Promise.all([grey, picture, paint])
  }, 25000)

  it('is on by default: the controls exist and a pan collects a row', async () => {
    expect(await page.evaluate(() => typeof window.doopGesturePerf?.enable)).toBe('function')
    expect(await page.evaluate(() => localStorage.getItem('doop:gesture-perf'))).toBeNull()
    const sent: Record<string, unknown>[] = []
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/performance' && r.postData()) sent.push(JSON.parse(r.postData()!))
    })
    await page.evaluate(() => window.canvasPageHarness.pan(-8, 30))
    await rest(page)
    expect(await rows(page)).toHaveLength(1)
    expect(sent.some((s) => s.kind === 'pan')).toBe(true)
    expect(sent.every((s) => Object.keys(s).sort().join(',') === 'kind,rows')).toBe(true)
  })

  it('once on, pan, zoom in and zoom out each get a row with build, band and visible/live counts', async () => {
    await page.evaluate(() => window.doopGesturePerf!.enable())
    expect(await page.evaluate(() => localStorage.getItem('doop:gesture-perf'))).toBe('1')
    const live = await page.evaluate(
      () => document.querySelectorAll('.stage iframe[data-doop-frame], .stage iframe[data-mount-frame]').length,
    )
    await page.evaluate(() => window.canvasPageHarness.pan(-4, 30))
    await rest(page)
    await play(page, ramp(1, 0.5))
    await rest(page)
    await play(page, ramp(0.5, 1))
    await rest(page)
    const got = await rows(page)
    expect(got.map((r) => [r.gesture, r.zoomBand])).toEqual([
      ['pan', '75-200%'],
      ['zoom-out', '75-200%'],
      ['zoom-out', '25-75%'],
      ['zoom-in', '25-75%'],
      ['zoom-in', '75-200%'],
    ])
    /* three screens are on the stage at 100%; the fourth (x 3000) is not */
    expect(got[0]).toMatchObject({ build: '0.0.0-test', visible: 3, live })
    for (const r of got) expect(r.frames).toBeGreaterThan(0)
    /* the readout prints the same table */
    const printed: string[] = []
    page.on('console', (m) => printed.push(m.text()))
    await page.evaluate(() => window.doopGesturePerf!.print())
    await rest(page)
    expect(printed.join('\n')).toContain('doop gesture perf')
  })

  it('reset clears the rows, and disable stops collecting and remembers the opt-out', async () => {
    await page.evaluate(() => window.doopGesturePerf!.enable())
    await page.evaluate(() => window.canvasPageHarness.pan(-4, 20))
    await rest(page)
    expect(await rows(page)).toHaveLength(1)
    await page.evaluate(() => window.doopGesturePerf!.reset())
    expect(await rows(page)).toEqual([])
    await page.evaluate(() => window.doopGesturePerf!.disable())
    expect(await page.evaluate(() => localStorage.getItem('doop:gesture-perf'))).toBe('0')
    await page.evaluate(() => window.canvasPageHarness.pan(4, 20))
    await rest(page)
    expect(await rows(page)).toEqual([])
  })

  it('stays on across a reload once turned on', async () => {
    await page.evaluate(() => window.doopGesturePerf!.enable())
    await showCanvasPage(page, frames)
    await page.evaluate(() => window.canvasPageHarness.setViewport(0, 0, 1))
    await rest(page)
    await page.evaluate(() => window.doopGesturePerf!.reset())
    await page.evaluate(() => window.canvasPageHarness.pan(-4, 20))
    await rest(page)
    expect((await rows(page)).map((r) => r.gesture)).toEqual(['pan'])
  })
})
