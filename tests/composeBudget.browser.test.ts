import { describe, it, expect } from 'vitest'
import { pagePerTest, fixtureUrl } from './browser.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { assertPictureBudget, measurePictures } from '../scripts/perf/measure-compose-pictures.ts'
describe.skipIf(!findBrowserPath())('RC-898 picture budget at default zoom', () => {
  const pages = pagePerTest()
  it('rejects a pictureless canvas with a loading banner when boot never finishes', async () => {
    const page = await pages.open()
    const got = await measurePictures(page, new URL(fixtureUrl('mountPicture.html')).origin, false, {
      hung: true,
      deadlineMs: 2500,
    })
    expect(got.progress).toContain('0/44 previews available')
    expect(got.grey).toBe(44)
    expect(got.telemetry.some((s) => s.kind === 'load' && s.rows.grey === 44)).toBe(true)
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
        expect(got.telemetry.some((s) => s.kind === 'load' && s.rows.firstPictureMs! > 0)).toBe(true)
        if (warm) expect(got.bootMs).toHaveLength(0)
        else expect(got.telemetry.some((s) => s.kind === 'screen' && s.rows.firstFrameMs! > 0)).toBe(true)
      },
      90000,
    )
})
