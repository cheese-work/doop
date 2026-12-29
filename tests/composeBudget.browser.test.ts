import { describe, it, expect, vi } from 'vitest'
import { pagePerTest, fixtureUrl } from './browser.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { assertPictureBudget, measurePictures } from '../scripts/perf/measure-compose-pictures.ts'
import { readPerformance, recordPerformance } from '../server/canvasPerformance.ts'

vi.mock('../server/storage.ts', () => ({ getObject: vi.fn(async () => null), putObject: vi.fn(async () => {}) }))

describe.skipIf(!findBrowserPath())('RC-898 picture budget at default zoom', () => {
  const pages = pagePerTest()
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
