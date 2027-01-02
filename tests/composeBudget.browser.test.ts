import { describe, it, expect, vi } from 'vitest'
import { pagePerTest, fixtureUrl } from './browser.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { assertPictureBudget, measurePictures } from '../scripts/perf/measure-compose-pictures.ts'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import { readPerformance, recordPerformance } from '../server/canvasPerformance.ts'

vi.mock('../server/storage.ts', () => ({ getObject: vi.fn(async () => null), putObject: vi.fn(async () => {}) }))

describe.skipIf(!findBrowserPath())('RC-898 picture budget at default zoom', () => {
  const pages = pagePerTest()
  it('loads a stored picture without the newer AbortSignal methods', async () => {
    const page = await pages.open()
    await page.evaluateOnNewDocument(() => {
      Reflect.deleteProperty(AbortSignal, 'any')
      Reflect.deleteProperty(AbortSignal, 'timeout')
    })
    const got = await measurePictures(page, new URL(fixtureUrl('mountPicture.html')).origin, true, {
      deadlineMs: 5000,
    })
    expect(got.pictures).toBe(44)
    expect(got.requests.documents).toBe(0)
  }, 15000)

  it.each(['focus', 'wake'] as const)('gives the next picture lookup slot to a frame marked %s', async (action) => {
    const page = await pages.open()
    const requested: string[] = []
    let releaseFirst = async () => {}
    await page.setRequestInterception(true)
    page.on('request', async (request) => {
      const path = new URL(request.url()).pathname
      const picture = /^\/api\/frames\/([^/]+)\/mount-picture$/.exec(path)
      if (picture) {
        requested.push(picture[1]!)
        if (requested.length === 1) releaseFirst = () => request.respond({ status: 404 })
        return
      }
      if (path.startsWith('/api/')) return request.respond({ status: 404 })
      await request.continue()
    })
    await page.goto(fixtureUrl('mountPicture.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    const html = mountMarkerHtml('/api/mounts/apps/compose/main/')
    await page.evaluate((html) => {
      const { mountHarness } = window as unknown as {
        mountHarness: { seedMany(frames: unknown[]): void; view(view: unknown): void }
      }
      mountHarness.view({ x: 0, y: 0, zoom: 1 })
      mountHarness.seedMany(
        Array.from({ length: 6 }, (_, index) => ({
          id: `picture-${index}`,
          canvasId: 'c',
          name: `Picture ${index}`,
          x: 320,
          y: 100 + 1500 * index,
          width: 100,
          height: 120,
          html,
          createdAt: 0,
          updatedAt: 0,
          updatedBy: 'u',
        })),
      )
    }, html)
    await expect.poll(() => requested.length).toBe(4)
    await page.evaluate((action) => {
      const { mountHarness } = window as unknown as { mountHarness: Record<'focus' | 'wake', (id: string) => void> }
      mountHarness[action]('picture-5')
    }, action)
    await releaseFirst()
    await expect.poll(() => requested[4]).toBe('picture-5')
  })

  it('stores one load completion and measures actual iframe boots across 44 screens', async () => {
    for (const warm of [true, false]) {
      const page = await pages.open()
      const build = warm ? 'warm' : 'cold'
      const got = await measurePictures(page, new URL(fixtureUrl('mountPicture.html')).origin, warm, {
        recordPerformance: (sample) => recordPerformance(sample, build),
      })
      expect(got.pictures).toBe(44)
      if (warm) expect.soft(got.telemetry.filter((sample) => sample.kind === 'load').length).toBeLessThan(10)
      for (const zoom of [0.14, 0.08]) {
        await page.evaluate((zoom) => {
          const harness = (window as unknown as { mountHarness: { view(v: unknown): void } }).mountHarness
          harness.view({ x: 60, y: 16, zoom })
          document.querySelector('.world')!.dispatchEvent(new Event('load'))
        }, zoom)
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      const stored = (await readPerformance()).filter((row) => row.build === build)
      const completions = stored.filter((row) => row.rows.allPicturesMs !== undefined)
      expect
        .soft(
          completions.map((row) => row.rows.pictures),
          `${build} saved completions`,
        )
        .toEqual([44])
      if (!warm) {
        const boots = stored.flatMap((row) => (row.rows.bootMs === undefined ? [] : [row.rows.bootMs]))
        expect.soft(boots).toHaveLength(44)
        expect.soft(Math.max(...boots)).toBeLessThan(2000)
      }
      await page.close()
    }
  }, 120_000)
  it('rejects a pictureless canvas with a loading banner when boot never finishes', async () => {
    const page = await pages.open()
    const got = await measurePictures(page, new URL(fixtureUrl('mountPicture.html')).origin, false, {
      hung: true,
      deadlineMs: 2500,
    })
    expect(got.progress).toContain('0/44 previews available')
    expect(got.grey).toBe(44)
    expect(() => assertPictureBudget(got, false)).toThrow('pictureless screens')
    expect(got.requests.documents).toBeLessThanOrEqual(2)
  }, 15000)
  for (const warm of [false, true])
    it(
      warm ? 'warm pictures need no boot' : 'cold queue shows progress and draws every screen',
      async () => {
        const page = await pages.open()
        const got = await measurePictures(page, new URL(fixtureUrl('mountPicture.html')).origin, warm)
        expect(() => assertPictureBudget(got, warm)).not.toThrow()
        if (!warm) expect(got.maxGrey).toBeGreaterThan(0)
        expect(got.requests.pictures).toBeGreaterThanOrEqual(44)
        // Initial identity, URL registration, then build identity: at most three reads per screen.
        expect(got.requests.pictures).toBeLessThanOrEqual(44 * 3)
        // Cold startup may cancel either boot slot once; warm lookup must never boot a page.
        expect(got.requests.documents, JSON.stringify(got.documentUrls)).toBeLessThanOrEqual(warm ? 0 : 46)
        expect(new Set(got.documentUrls).size).toBe(warm ? 0 : 44)
        expect(got.pictures).toBe(44)
        // A deterministic 200 ms per-page network delay, the two-page cap, and 600 ms capture settle.
        expect(got.firstPictureMs).not.toBeNull()
        expect(got.firstPictureMs!).toBeLessThan(warm ? 2000 : 4000)
        expect(got.allPicturesMs).not.toBeNull()
        expect(got.allPicturesMs!).toBeLessThan(60000)
        if (warm) expect(got.bootMs).toHaveLength(0)
      },
      90000,
    )
})
