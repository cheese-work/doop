/* S4 item 6 (CHE-13190): back to 100%.
 *
 *   npx tsx scripts/mount-zoom-s4/item6-back-to-100.ts
 *
 * Part A, one session: playback paused at 100%, screenshot of the frame; zoom to 334%, wait for the crop; back
 *   to 100%. Pass: `data-mount-crop` gone (crop: null posted), and SSIM of the frame at 100% after against
 *   before is 0.98 or more.
 * Part B, a fresh page load: zoom to 334% at once, so the mount's first load happens while zoomed; wait for the
 *   crop; back to 100%. Pass: the keep-alive picture exists, which is the frame's `mount-backdrop` image with a
 *   non-empty src (the store's getMountSnapshotUrl is not null). */
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { ssim, type Raw } from './lib.ts'
import { FRAME, runItem, sleep, type App } from './rig.ts'

const ZOOM = 3.34

async function frameShot(app: App) {
  const box = await app.frameBox()
  return app.shot({
    x: Math.max(0, box.x),
    y: Math.max(0, box.y),
    width: Math.min(box.width, app.options.window.width - Math.max(0, box.x)),
    height: Math.min(box.height, app.options.window.height - Math.max(0, box.y)),
  })
}

/** the same frame with the video surface (dp x 12-378, y 48-640 of the 390x844 frame) painted flat, to tell the video apart from the rest of the UI */
function maskVideo(raw: Raw): Raw {
  const k = raw.width / FRAME.width
  const data = Uint8Array.from(raw.data)
  for (let y = Math.round(48 * k); y < Math.round(640 * k); y++)
    for (let x = Math.round(12 * k); x < Math.round(378 * k); x++)
      data.fill(0, (y * raw.width + x) * raw.channels, (y * raw.width + x + 1) * raw.channels)
  return { ...raw, data }
}

void runItem({
  item: 6,
  title: 'back to 100%: crop null, SSIM 0.98 or more vs before, keep-alive picture after a first load while zoomed',
  async measure(app) {
    const failures: string[] = []
    const values: Record<string, unknown> = {}

    /* Part A */
    await app.focusFrame()
    await app.zoomTo(1)
    await app.pause()
    await sleep(500)
    const boxBefore = await app.frameBox()
    const before = await frameShot(app)
    /* control: a second shot with nothing in between; a score under 0.98 here means the frame is still moving, not the zoom */
    await sleep(1000)
    const control = await frameShot(app)
    const controlScore = ssim(before, control)
    await app.zoomTo(ZOOM)
    const crop = await app.waitCrop(ZOOM)
    await sleep(1000)
    await app.zoomTo(1)
    let cleared = true
    try {
      await app.waitNoCrop()
    } catch {
      cleared = false
    }
    await sleep(2000)
    const boxAfter = await app.frameBox()
    const after = await frameShot(app)
    if (process.env.S4_DUMP) {
      const tag = `${app.options.window.width}`
      writeFileSync(
        `${process.env.S4_DUMP}/i6-${tag}-before.png`,
        await sharp(Buffer.from(before.data), { raw: { width: before.width, height: before.height, channels: 4 } })
          .png()
          .toBuffer(),
      )
      writeFileSync(
        `${process.env.S4_DUMP}/i6-${tag}-after.png`,
        await sharp(Buffer.from(after.data), { raw: { width: after.width, height: after.height, channels: 4 } })
          .png()
          .toBuffer(),
      )
    }
    let score: number | null = null
    try {
      score = ssim(before, after)
      if (score < 0.98) failures.push(`SSIM ${score.toFixed(4)} is below 0.98`)
    } catch (e) {
      failures.push(`SSIM not computed: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (!cleared) failures.push('data-mount-crop is still set at 100%')
    values.back = {
      cropAt334: crop,
      cropClearedAt100: cleared,
      ssim: score,
      ssimOutsideVideo: ssim(maskVideo(before), maskVideo(after)),
      controlSsimNoZoom: controlScore,
      frameSizeDp: FRAME,
      boxBefore,
      boxAfter,
    }

    /* Part B */
    await app.page.reload({ waitUntil: 'domcontentloaded' })
    await app.page.waitForSelector('[data-testid="neutral-extension-mount"]', { timeout: 120_000 })
    await app.focusFrame()
    await app.zoomTo(ZOOM)
    const cropB = await app.waitCrop(ZOOM, 120_000)
    await sleep(1000)
    await app.zoomTo(1)
    await app.waitNoCrop().catch(() => undefined)
    await sleep(1500)
    const backdrop = await app.page.evaluate(() => {
      const img = document.querySelector('[data-testid="mount-backdrop"]')
      return img ? (img.getAttribute('src') ?? '') : null
    })
    values.firstLoadWhileZoomed = {
      cropAt334: cropB,
      backdropPresent: backdrop !== null,
      backdropSrcPrefix: backdrop?.slice(0, 40) ?? null,
    }
    if (!backdrop) failures.push('no keep-alive picture (mount-backdrop with a src) after a first load while zoomed')
    return { values, failures }
  },
})
