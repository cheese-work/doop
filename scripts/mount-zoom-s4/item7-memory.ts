/* S4 item 7 (CHE-13190): memory with 12 stacked live mounts.
 *
 *   npx tsx scripts/mount-zoom-s4/item7-memory.ts
 *
 * 12 mount frames at the same place on one stage. For each of 1600% and 334%, and for each of a plain run and
 * one launched with `--force-gpu-mem-available-mb=1024`:
 *   - baseline GPU process RSS at 100%, then the peak over 5 s after the zoom: growth must be 512 MB or less
 *   - controller total: the sum of w x h x scale^2 x dpr^2 over every `data-mount-crop`, in MP: 48 or less
 *   - `webglcontextlost` events seen on the page (the rig listens in capture phase on every document): 0
 *   - blank frame: the screenshot of the stage must not be one colour (dominant share under 0.999) */
import { CROP_BUDGET_MP, dominantShare, totalCropMegapixels } from './lib.ts'
import { DSF, withMountApp, runItem, sleep, waitMountsReady, type App } from './rig.ts'

const ZOOMS = [16, 3.34]
const GROWTH_LIMIT_MB = 512

async function measureAt(app: App, zoom: number) {
  const t0 = Date.now()
  const step = (what: string) =>
    console.error(`[item7 ${Math.round(zoom * 100)}%] ${what} at ${Math.round((Date.now() - t0) / 1000)} s`)
  const failures: string[] = []
  const key = `${Math.round(zoom * 100)}%`
  const { width, height } = app.options.window
  /* a fresh page per case, so the previous case's GPU memory is not in this case's baseline */
  await app.page.reload({ waitUntil: 'domcontentloaded' })
  await waitMountsReady(app, app.options.frames, false, 180_000)
  await app.zoomTo(1)
  step('at 100%')
  await sleep(8000)
  const base = await app.gpuRssKb()
  await app.focusFrame()
  step('focused')
  await app.zoomTo(zoom)
  step('zoomed')
  await sleep(1000)
  let peak = base ?? 0
  for (let i = 0; i < 20; i++) {
    const rss = await app.gpuRssKb()
    if (rss !== null && rss > peak) peak = rss
    await sleep(250)
  }
  step('rss sampled')
  const attrs = await app.cropAttrs()
  const msgs = (await app.mountMessages()).events
  /* senders that are still a live iframe now: a replaced iframe's earlier ready no longer counts */
  const live = await app.page.evaluate(() => {
    const rec = (window as unknown as { __mountMsgs?: { sources: unknown[] } }).__mountMsgs
    const wins = new Set(
      Array.from(document.querySelectorAll('iframe')).flatMap((f) => (f.contentWindow ? [f.contentWindow] : [])),
    )
    return (rec?.sources ?? []).map((s, i) => (wins.has(s as Window) ? i : -1)).filter((i) => i >= 0)
  })
  const liveSet = new Set(live)
  const readyMounts = new Set(
    msgs.filter((e) => e.type === 'mount:ready' && e.crop && liveSet.has(e.from)).map((e) => e.from),
  ).size
  if (readyMounts < app.options.frames)
    failures.push(
      `${key}: ${readyMounts} of ${app.options.frames} mounts ready and crop capable at the measurement point`,
    )
  const totalMp = totalCropMegapixels(attrs, DSF)
  const lost = await app.page.evaluate(() => (window as unknown as { __lost?: number }).__lost ?? 0)
  /* the mount-content region only (the frame's box inside the window): UI chrome around it cannot hide a blank mount */
  const box = await app.frameBox()
  const x0 = Math.max(0, Math.floor(box.x))
  const y0 = Math.max(0, Math.floor(box.y))
  const clip = {
    x: x0,
    y: y0,
    width: Math.max(1, Math.min(width, Math.ceil(box.x + box.width)) - x0),
    height: Math.max(1, Math.min(height, Math.ceil(box.y + box.height)) - y0),
  }
  const shot = await app.shot(clip)
  step('mount region shot')
  const dominant = dominantShare(shot)
  const growthMb = base === null ? null : (peak - base) / 1024
  if (base === null) failures.push(`${key}: no GPU process found under the browser pid (is /proc readable?)`)
  else if (growthMb! > GROWTH_LIMIT_MB)
    failures.push(`${key}: GPU RSS grew ${growthMb!.toFixed(0)} MB (limit ${GROWTH_LIMIT_MB})`)
  if (totalMp > CROP_BUDGET_MP) failures.push(`${key}: crops total ${totalMp.toFixed(1)} MP (limit ${CROP_BUDGET_MP})`)
  if (lost > 0) failures.push(`${key}: ${lost} webglcontextlost event(s)`)
  if (dominant >= 0.999)
    failures.push(`${key}: the mount region is one colour (${dominant.toFixed(4)}): a blank mount region`)
  return {
    failures,
    values: {
      mountIframes: attrs.length,
      readyCropCapableMounts: readyMounts,
      mountsWithCrop: attrs.filter(Boolean).length,
      gpuRssBaselineMb: base === null ? null : Math.round(base / 1024),
      gpuRssPeakMb: Math.round(peak / 1024),
      gpuRssGrowthMb: growthMb === null ? null : Math.round(growthMb),
      controllerTotalMp: Number(totalMp.toFixed(2)),
      webglContextLost: lost,
      mountRegionClip: clip,
      mountRegionDominantColourShare: Number(dominant.toFixed(4)),
    },
  }
}

void runItem({
  item: 7,
  title:
    '12 stacked live mounts at 1600% and 334%: 48 MP, GPU RSS growth 512 MB, no context loss under 1024 MB of GPU memory',
  rig: { frames: 12, stacked: true },
  async measure(app, size) {
    const failures: string[] = []
    const values: Record<string, unknown> = {}
    /* S4_ITEM7_ONLY=plain|capped runs one half (each takes 2 to 6 minutes on X99); default both */
    const only = process.env.S4_ITEM7_ONLY
    if (only !== 'capped')
      for (const zoom of ZOOMS) {
        const r = await measureAt(app, zoom)
        values[`plain ${Math.round(zoom * 100)}%`] = r.values
        failures.push(...r.failures.map((f) => `plain: ${f}`))
      }
    /* the constrained GPU run needs its own browser: the flag is a launch flag */
    if (only === 'plain') return { values, failures }
    const constrained = await withMountApp(
      { window: size, frames: 12, stacked: true, chromeArgs: ['--force-gpu-mem-available-mb=1024'] },
      async (capped) => {
        const out: Record<string, unknown> = {}
        const fails: string[] = []
        for (const zoom of ZOOMS) {
          const r = await measureAt(capped, zoom)
          out[`${Math.round(zoom * 100)}%`] = r.values
          fails.push(...r.failures)
        }
        return { out, fails }
      },
    )
    values['--force-gpu-mem-available-mb=1024'] = constrained.out
    failures.push(...constrained.fails.map((f) => `gpu-mem 1024: ${f}`))
    return { values, failures }
  },
})
