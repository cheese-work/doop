import { describe, it, expect } from 'vitest'
import { pagePerTest, fixtureUrl } from './browser.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { measurePictures } from '../scripts/perf/measure-compose-pictures.ts'
describe.skipIf(!findBrowserPath())('RC-898 picture budget at default zoom', () => {
  const pages = pagePerTest()
  for (const warm of [false, true])
    it(
      warm ? 'warm pictures need no boot' : 'cold queue shows progress and draws every screen',
      async () => {
        const page = await pages.open()
        const got = await measurePictures(page, new URL(fixtureUrl('mountPicture.html')).origin, warm)
        expect(got.maxGrey).toBe(0)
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
