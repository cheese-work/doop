/* S4 item 4 (CHE-13190): export PNG at 334%.
 *
 *   npx tsx scripts/mount-zoom-s4/item4-export.ts
 *
 * Selects the frame, pauses playback (so two exports differ only by the code under test, not by the video),
 * exports once at 100% and once at 334% through the Inspector's Export button at export scale 2, and prints:
 *   - the PNG size of both and the expected size (frame size x export scale)
 *   - SSIM of the 334% export against the 100% export (pass: 0.98 or more)
 *   - `data-mount-crop` before the export, 1.5 s after it (pass: the same crop, or a later one when the camera
 *     moved: this run never moves it, so the same) */
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { ssim } from './lib.ts'
import { FRAME, runItem, sleep } from './rig.ts'

const EXPORT_SCALE = 2
const ZOOM = 3.34

async function raw(file: string) {
  const { data, info } = await sharp(readFileSync(file)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height, channels: 4 as const }
}

void runItem({
  item: 4,
  title: 'export PNG at 334%: full frame at export scale, SSIM 0.98 or more vs the 100% export, crop restored',
  rig: { exportScale: EXPORT_SCALE },
  async measure(app) {
    const failures: string[] = []
    await app.focusFrame()
    await app.zoomTo(1)
    await app.pause()
    const at100 = await app.exportPng('export-100')
    await app.zoomTo(ZOOM)
    const cropBefore = await app.waitCrop(ZOOM)
    await sleep(1000)
    app.clearTiles()
    const at334 = await app.exportPng('export-334')
    await sleep(1500)
    const cropAfter = await app.crop()
    const expected = { width: FRAME.width * EXPORT_SCALE, height: FRAME.height * EXPORT_SCALE }
    for (const [name, r] of [
      ['100%', at100],
      ['334%', at334],
    ] as const) {
      if (r.width !== expected.width || r.height !== expected.height)
        failures.push(`${name} export is ${r.width}x${r.height}, expected ${expected.width}x${expected.height}`)
    }
    let score: number | null = null
    try {
      score = ssim(await raw(at100.file), await raw(at334.file))
      if (score < 0.98) failures.push(`SSIM ${score.toFixed(4)} is below 0.98`)
    } catch (e) {
      failures.push(`SSIM not computed: ${e instanceof Error ? e.message : String(e)}`)
    }
    const same = JSON.stringify(cropBefore) === JSON.stringify(cropAfter)
    if (!cropAfter) failures.push('no crop after the export')
    else if (!same)
      failures.push(
        `crop after the export ${JSON.stringify(cropAfter)} is not the crop before ${JSON.stringify(cropBefore)}`,
      )
    return {
      values: {
        exportScale: EXPORT_SCALE,
        expectedSize: expected,
        export100: { width: at100.width, height: at100.height },
        export334: { width: at334.width, height: at334.height },
        ssim: score,
        cropBefore,
        cropAfter,
        cropRestored: same,
        tileRequestsDuringExport: app.tiles.length,
      },
      failures,
    }
  },
})
