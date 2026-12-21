/* A frame iframe costs memory in proportion to its area × DPR² whether or not
   it is on screen (a 2200×5500 frame at DPR 3 is ~430 MiB), and iOS Safari
   kills a tab that holds a few of them. Only frames near the camera, big
   enough on screen to read, and among the nearest few get an iframe; the rest
   keep their box and show the stored preview image. */

type Box = { id: string; x: number; y: number; width: number; height: number }

/** How far past the stage edge a frame still mounts, in stage sizes: a pan
 *  reveals a loaded frame, not a blank one. */
const MARGIN = 1

/** A frame narrower than this on screen (px) is not readable live: it shows its preview. */
export const MIN_LIVE_WIDTH = 160

/** At most this many frames hold an iframe at once, nearest the stage centre first.
 *  The selection is extra: it always keeps its iframe. */
export const MAX_LIVE_FRAMES = 24

/** At most this many mount frames hold an iframe at once, nearest the stage centre first (RC-290). A live Compose
 *  page holds a WebGL context, and Chrome keeps 16 per page and drops the oldest past that, so the mounts get their
 *  own cap well under it, and every live page shares the editor's main thread, so a pan stays smooth only with a few
 *  (Cheese, 21 Dec: no white flash or WebGL thrash at 50%). Every other mount on screen shows its picture. */
export const MAX_LIVE_MOUNTS = 4

/** At most this many mount frames too small to read live boot at once only to have their picture taken (RC-290). */
export const PREVIEW_BOOTS = 2

export interface MountCulling {
  /** the frames that are mounts: they count against MAX_LIVE_MOUNTS instead of MAX_LIVE_FRAMES */
  mounts?: ReadonlySet<string>
  /** mounts with no picture yet: near but too small to read, they boot (PREVIEW_BOOTS at a time) to have one taken */
  needPicture?: ReadonlySet<string>
}

/** Ids of the frames that should hold an iframe: those whose screen rect is
 *  within MARGIN stages of the stage and at least MIN_LIVE_WIDTH wide, the
 *  MAX_LIVE_FRAMES nearest the stage centre (MAX_LIVE_MOUNTS for mounts), plus
 *  `keep` (the selection), plus the nearest mounts that still need a picture. */
export function framesToMount(
  frames: Box[],
  viewport: { x: number; y: number; zoom: number },
  stage: { width: number; height: number },
  keep: ReadonlySet<string>,
  { mounts, needPicture }: MountCulling = {},
): Set<string> {
  if (stage.width <= 0 || stage.height <= 0) return new Set(frames.map((f) => f.id))
  const mx = stage.width * MARGIN
  const my = stage.height * MARGIN
  const cx = stage.width / 2
  const cy = stage.height / 2
  const candidates: { id: string; dist: number }[] = []
  const live: { id: string; dist: number }[] = []
  const previews: { id: string; dist: number }[] = []
  const mounted = new Set<string>()
  for (const f of frames) {
    const left = f.x * viewport.zoom + viewport.x
    const top = f.y * viewport.zoom + viewport.y
    const near =
      left < stage.width + mx &&
      left + f.width * viewport.zoom > -mx &&
      top < stage.height + my &&
      top + f.height * viewport.zoom > -my
    if (keep.has(f.id) || !near) {
      if (keep.has(f.id)) mounted.add(f.id)
      continue
    }
    const dx = left + (f.width * viewport.zoom) / 2 - cx
    const dy = top + (f.height * viewport.zoom) / 2 - cy
    const c = { id: f.id, dist: dx * dx + dy * dy }
    if (f.width * viewport.zoom >= MIN_LIVE_WIDTH) (mounts?.has(f.id) ? live : candidates).push(c)
    else if (needPicture?.has(f.id)) previews.push(c)
  }
  const nearest = (list: { id: string; dist: number }[], n: number) =>
    list.sort((a, b) => a.dist - b.dist).slice(0, Math.max(0, n))
  for (const c of nearest(candidates, MAX_LIVE_FRAMES)) mounted.add(c.id)
  const liveMounts = nearest(live, MAX_LIVE_MOUNTS)
  for (const c of liveMounts) mounted.add(c.id)
  for (const c of nearest(previews, Math.min(PREVIEW_BOOTS, MAX_LIVE_MOUNTS - liveMounts.length))) mounted.add(c.id)
  return mounted
}
