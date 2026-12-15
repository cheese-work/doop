/* S4 item 5 (CHE-13190): hand click and Select overlay at 334%, within 2 px.
 *
 *   npx tsx scripts/mount-zoom-s4/item5-pointer.ts
 *
 * The known element is whatever the mount has at the centre of the video region (DOOP_REAL_MOUNT_VIDEO_RECT).
 *   Select (V): click that point at 100%, read the selection overlay (`mount-selection-box`: node id and
 *     screen box); click the same dp point at 334% (the point under the window centre). Pass: the same node
 *     id, and each edge of the 334% overlay within 2 px of the 100% overlay scaled by 3.34 about the frame origin.
 *   Hand (H): a pointerdown listener in the mount document (same origin through /api/mounts) records where a
 *     click lands. Pass: the click reaches the mount (the hit element at the point is the iframe), and its
 *     coordinates in the mount are within 2 dp of the clicked dp point, either as is or less the crop origin
 *     (both are printed; which one the mount uses is a finding about the mount, not a failure). */
import { rectCenter, type Rect } from './lib.ts'
import { runItem, sleep, VIDEO_RECT, type App } from './rig.ts'

const ZOOM = 3.34
const TOLERANCE_PX = 2

interface Overlay {
  nodeId: string | null
  box: Rect
  clicks: number
}

async function select(app: App, at: { x: number; y: number }): Promise<Overlay | null> {
  for (let clicks = 1; clicks <= 3; clicks++) {
    await app.page.mouse.click(at.x, at.y)
    await sleep(700)
    const o = await app.page.evaluate(() => {
      const el = document.querySelector('[data-testid="mount-selection-box"]')
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { nodeId: el.getAttribute('data-node-id'), box: { x: r.x, y: r.y, width: r.width, height: r.height } }
    })
    if (o) return { ...o, clicks }
  }
  return null
}

void runItem({
  item: 5,
  title: 'hand click and Select overlay at 334% within 2 px',
  async measure(app, size) {
    const failures: string[] = []
    const values: Record<string, unknown> = {}
    const p = rectCenter(VIDEO_RECT)
    const centre = { x: size.width / 2, y: size.height / 2 }
    await app.focusFrame()
    await app.zoomTo(1)
    await sleep(500)

    /* Select at 100% */
    await app.tool('select')
    const frame100 = await app.frameBox()
    const z100 = frame100.width / 390
    const at100 = await app.screenPoint(p.x, p.y)
    const sel100 = await select(app, at100)
    if (!sel100) failures.push('no selection overlay after clicking the known element at 100%')
    /* Select at 334%, the same dp point under the window centre */
    await app.tool('select')
    await app.zoomTo(ZOOM)
    await app.waitCrop(ZOOM)
    await app.centerOn(p.x, p.y, centre)
    await sleep(1000)
    const frame334 = await app.frameBox()
    const sel334 = await select(app, centre)
    if (!sel334) failures.push('no selection overlay after clicking the known element at 334%')
    if (sel100 && sel334) {
      const k = frame334.width / frame100.width
      const expected = {
        x: frame334.x + (sel100.box.x - frame100.x) * k,
        y: frame334.y + (sel100.box.y - frame100.y) * k,
        width: sel100.box.width * k,
        height: sel100.box.height * k,
      }
      const d = {
        left: sel334.box.x - expected.x,
        top: sel334.box.y - expected.y,
        right: sel334.box.x + sel334.box.width - (expected.x + expected.width),
        bottom: sel334.box.y + sel334.box.height - (expected.y + expected.height),
      }
      const worst = Math.max(...Object.values(d).map(Math.abs))
      values.select = {
        node100: sel100.nodeId,
        node334: sel334.nodeId,
        clicksNeeded: { at100: sel100.clicks, at334: sel334.clicks },
        zoomRatio: k,
        zoomAt100: z100,
        overlay100: sel100.box,
        overlay334: sel334.box,
        expectedOverlay334: expected,
        edgeDeltaPx: d,
        worstEdgeDeltaPx: worst,
      }
      if (sel100.nodeId !== sel334.nodeId) failures.push(`node ${sel334.nodeId} at 334%, ${sel100.nodeId} at 100%`)
      if (worst > TOLERANCE_PX)
        failures.push(`Select overlay is ${worst.toFixed(2)} px off at 334% (limit ${TOLERANCE_PX})`)
    }

    /* Hand at 334% */
    await app.tool('hand')
    await app.page.evaluate(() => {
      const w = window as unknown as { __pd?: { x: number; y: number }[] }
      w.__pd = []
      const iframe = document.querySelector('[data-testid="neutral-extension-mount"]') as HTMLIFrameElement | null
      try {
        iframe?.contentDocument?.addEventListener(
          'pointerdown',
          (e) => w.__pd!.push({ x: e.clientX, y: e.clientY }),
          true,
        )
      } catch {
        /* cross-origin document: reported below */
      }
    })
    const hit = await app.page.evaluate(
      (x: number, y: number) => {
        const el = document.elementFromPoint(x, y)
        return { tag: el?.tagName ?? null, isMount: el?.getAttribute('data-testid') === 'neutral-extension-mount' }
      },
      centre.x,
      centre.y,
    )
    await app.page.mouse.click(centre.x, centre.y)
    await sleep(500)
    const down = await app.page.evaluate(() => (window as unknown as { __pd?: { x: number; y: number }[] }).__pd ?? [])
    const crop = await app.crop()
    /* the mount's document is the iframe's viewport: its CSS px are frame dp x crop scale, from the crop's origin */
    const scale = crop?.scale ?? 1
    const toDp = down[0] && crop ? { x: down[0].x / scale + crop.x, y: down[0].y / scale + crop.y } : null
    const delta = toDp ? Math.max(Math.abs(toDp.x - p.x), Math.abs(toDp.y - p.y)) : null
    values.hand = {
      hitElement: hit,
      pointerdownInMount: down[0] ?? null,
      clickedDp: p,
      crop,
      reachedDp: toDp,
      deltaDp: delta,
    }
    if (!hit.isMount) failures.push(`the Hand click lands on ${hit.tag}, not the mount iframe`)
    if (!down[0])
      failures.push('the mount document saw no pointerdown from the Hand click (or its document is not readable)')
    else if ((delta ?? Infinity) > TOLERANCE_PX)
      failures.push(`the Hand click reached the mount ${(delta ?? Infinity).toFixed(2)} dp off (limit ${TOLERANCE_PX})`)
    return { values, failures }
  },
})
