/* S4 item 6 (CHE-13190): back to 100%.
 *
 *   npx tsx scripts/mount-zoom-s4/item6-back-to-100.ts
 *
 * Part A, one session: playback paused at 100%, screenshot of the frame; zoom to 334%, wait for the crop; back
 *   to 100%. Pass: `data-mount-crop` gone (crop: null posted), and SSIM of the frame at 100% after against
 *   before is 0.98 or more.
 * Part B, a fresh page load: zoom to 334% at once, so the mount's first load happens while zoomed; wait for the
 *   crop; back to 100%. Pass: armed before the zoom-out, the frame stays live, the tested frame answers
 *   mount:snapshot, and the app's keep-alive cache (`getMountSnapshotUrl`, read from the page through
 *   `mountSnapshotUrls`) holds a new or changed URL for it. A mount-backdrop never writes that cache. */
import { writeFileSync } from 'node:fs'
import sharp from 'sharp'
import { newKeepAliveEntries, ssim, type Raw } from './lib.ts'
import { FRAME, runItem, sleep, type App } from './rig.ts'
import type { HTTPRequest } from 'puppeteer-core'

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

    /* Part B: the first mount of the session is still booting while the camera is already at 334% */
    /* hold every mount-host request until 334% is set, so the first ready always comes after the zoom (the race of rounds 5 and 6) */
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    await app.page.setRequestInterception(true)
    const hold = (req: HTTPRequest) => {
      if (!/\/api\/mounts\//.test(req.url())) return void req.continue().catch(() => undefined)
      void gate.then(() => req.continue().catch(() => undefined))
    }
    app.page.on('request', hold)
    await app.page.reload({ waitUntil: 'domcontentloaded' })
    await app.page.waitForSelector('[data-frame-title]', { timeout: 120_000 })
    const readyAtZoom = await app.page.evaluate(
      () => document.querySelectorAll('[data-testid="neutral-extension-mount"]').length,
    )
    await app.focusFrame()
    await app.zoomTo(ZOOM)
    const zoomedAt = (await app.mountMessages()).now
    release()
    app.page.off('request', hold)
    await app.page.setRequestInterception(false).catch(() => undefined)
    const cropB = await app.waitCrop(ZOOM, 180_000)
    await sleep(1000)
    /* armed before the zoom-out, so every reply during zoomTo's own settle is seen; the mount stays live throughout */
    const armedAt = (await app.mountMessages()).now
    const cacheBefore = await app.keepAliveUrls()
    await app.zoomTo(1)
    await app.waitNoCrop().catch(() => undefined)
    const mountLiveAfterZoomOut = await app.page.evaluate(
      () => document.querySelectorAll('[data-testid="neutral-extension-mount"]').length,
    )
    /* the app's own keep-alive cache (getMountSnapshotUrl per frame), read before and after: a new or changed URL is a
     * capture stored while the frame stayed live. The backdrop pump never writes it. */
    let cacheAfter: Record<string, string> = {}
    let entries: string[] = []
    const deadline = Date.now() + 15_000
    do {
      cacheAfter = await app.keepAliveUrls()
      entries = newKeepAliveEntries(cacheBefore, cacheAfter)
      if (entries.length) break
      await sleep(500)
    } while (Date.now() < deadline)
    const msgs = (await app.mountMessages()).events
    const firstReady = msgs.find((e) => e.type === 'mount:ready')
    /* only the answer of the mount that was zoomed (the first to speak), not any other mount or backdrop */
    const answersAfterZoomOut = msgs.filter(
      (e) => e.type === 'mount:snapshot' && e.t >= armedAt && e.from === firstReady?.from,
    )
    values.firstLoadWhileZoomed = {
      firstReadyAtMs: firstReady?.t ?? null,
      zoomedTo334AtMs: zoomedAt,
      zoomedOutAtMs: armedAt,
      snapshotAnswersAfterZoomOut: answersAfterZoomOut.length,
      mountElementsWhenZoomStarted: readyAtZoom,
      cropAt334: cropB,
      armedAt,
      mountLiveAfterZoomOut,
      keepAliveCacheBefore: cacheBefore,
      keepAliveCacheAfter: cacheAfter,
      newKeepAliveEntries: entries,
    }
    if (!firstReady) failures.push('no mount:ready seen after the reload')
    else if (firstReady.t < zoomedAt)
      failures.push(`the first mount was ready at ${firstReady.t} ms, before 334% was set at ${zoomedAt} ms`)
    if (answersAfterZoomOut.length === 0)
      failures.push('no mount:snapshot answer after zoom-out: no keep-alive capture was made')
    if (mountLiveAfterZoomOut === 0)
      failures.push('the mount was not live after zoom-out: a capture from a live frame was not tested')
    if (entries.length === 0)
      failures.push(
        `getMountSnapshotUrl gave no new or changed URL within 15 s of zoom-out; cache before ${JSON.stringify(cacheBefore)}, after ${JSON.stringify(cacheAfter)} (a mount-backdrop does not write it; needs host captureSnapshot, CHE-13211)`,
      )
    return { values, failures }
  },
})
