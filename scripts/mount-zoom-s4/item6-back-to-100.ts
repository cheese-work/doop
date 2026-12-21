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
import { freshCapture, ssim, type Raw } from './lib.ts'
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

    /* Part B: the first mount of the session is still booting while the camera is already at 334% */
    /* hold every mount-host request until 334% is set, so the first ready always comes after the zoom (the race of rounds 5 and 6) */
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    await app.page.route(/\/api\/mounts\//, async (route) => {
      await gate
      await route.continue().catch(() => undefined)
    })
    await app.page.reload({ waitUntil: 'domcontentloaded' })
    await app.page.waitForSelector('[data-frame-title]', { timeout: 120_000 })
    const readyAtZoom = await app.page.evaluate(
      () => document.querySelectorAll('[data-testid="neutral-extension-mount"]').length,
    )
    await app.focusFrame()
    await app.zoomTo(ZOOM)
    const zoomedAt = (await app.mountMessages()).now
    release()
    await app.page.unroute(/\/api\/mounts\//).catch(() => undefined)
    /* a keep-alive picture is a captured one (blob: or data: url); the static /snapshots fallback is not */
    const pictures = () =>
      app.page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-testid="mount-backdrop"], [data-testid="mount-snapshot"]')).map(
          (el) => ({ testid: el.getAttribute('data-testid'), src: (el.getAttribute('src') ?? '').slice(0, 60) }),
        ),
      )
    const cropB = await app.waitCrop(ZOOM, 180_000)
    await sleep(1000)
    /* pictures already on the page while zoomed: a backdrop from before the zoom-out is not a capture made by it */
    const picturesWhileZoomed = await pictures()
    await app.zoomTo(1)
    await app.waitNoCrop().catch(() => undefined)
    const zoomedOutAt = (await app.mountMessages()).now
    let found: { testid: string | null; src: string } | undefined
    let all: Awaited<ReturnType<typeof pictures>> = []
    const deadline = Date.now() + 15_000
    do {
      all = await pictures()
      found = freshCapture(picturesWhileZoomed, all)
      if (found) break
      await sleep(500)
    } while (Date.now() < deadline)
    const msgs = (await app.mountMessages()).events
    const firstReady = msgs.find((e) => e.type === 'mount:ready')
    /* only the answer of the mount that was zoomed (the first to speak), not any other mount or backdrop */
    const answersAfterZoomOut = msgs.filter(
      (e) => e.type === 'mount:snapshot' && e.t >= zoomedOutAt && e.from === firstReady?.from,
    )
    values.firstLoadWhileZoomed = {
      firstReadyAtMs: firstReady?.t ?? null,
      zoomedTo334AtMs: zoomedAt,
      zoomedOutAtMs: zoomedOutAt,
      snapshotAnswersAfterZoomOut: answersAfterZoomOut.length,
      mountElementsWhenZoomStarted: readyAtZoom,
      cropAt334: cropB,
      picturesWhileZoomed,
      pictures: all,
      capturedPicture: found ?? null,
    }
    if (!firstReady) failures.push('no mount:ready seen after the reload')
    else if (firstReady.t < zoomedAt)
      failures.push(`the first mount was ready at ${firstReady.t} ms, before 334% was set at ${zoomedAt} ms`)
    if (answersAfterZoomOut.length === 0)
      failures.push('no mount:snapshot answer after zoom-out: no keep-alive capture was made')
    if (!found)
      failures.push(
        `no new mount-snapshot capture (a mount-backdrop does not count) (blob:/data: not already on the page while zoomed) within 15 s of zoom-out; found ${JSON.stringify(all)} (static fallback is not a capture; needs host captureSnapshot, CHE-13211)`,
      )
    return { values, failures }
  },
})
