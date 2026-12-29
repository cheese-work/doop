/* A frame iframe costs memory in proportion to its area × DPR² whether or not
   it is on screen (a 2200×5500 frame at DPR 3 is ~430 MiB), and iOS Safari
   kills a tab that holds a few of them. Only frames near the camera, big
   enough on screen to read, and among the nearest few get an iframe; the rest
   keep their box and show the stored preview image. */

type Point = { x: number; y: number }
type View = Point & { zoom: number }
type StageSize = { width: number; height: number }
type Box = { id: string; x: number; y: number; width: number; height: number; hidden?: boolean }

/** How far past the stage edge a frame still mounts, in stage sizes: a pan
 *  reveals a loaded frame, not a blank one. */
const MARGIN = 1

/** A frame narrower than this on screen (px) is not readable live: it shows its preview. */
const MIN_LIVE_WIDTH = 160

/** At most this many frames hold an iframe at once, nearest the stage centre first.
 *  The selection is extra: it always keeps its iframe. */
const MAX_LIVE_FRAMES = 24

/** Mount frames that hold a live page at once, whatever the zoom and for whatever reason (RC-301): each costs a WebGL
 *  context, 80 to 150 MB and a share of the main thread. Every other mount shows its picture. */
export const MAX_LIVE_MOUNTS = 2

/** The visible tier comes first even if an off-screen frame's centre is closer to the pointer. */
export function mountPictureOrder<T extends Box>(frames: T[], viewport: View, stage: StageSize, pivot?: Point): T[] {
  const { x, y } = pivot ?? { x: stage.width / 2, y: stage.height / 2 }
  const { zoom } = viewport
  return frames
    .filter((f) => !f.hidden)
    .map((f) => {
      const left = f.x * zoom + viewport.x
      const top = f.y * zoom + viewport.y
      const width = f.width * zoom
      const height = f.height * zoom
      const visible = left < stage.width && left + width > 0 && top < stage.height && top + height > 0
      const dist = (left + width / 2 - x) ** 2 + (top + height / 2 - y) ** 2
      return { f, visible, dist }
    })
    .sort((a, b) => Number(b.visible) - Number(a.visible) || a.dist - b.dist)
    .map(({ f }) => f)
}

export interface MountCulling {
  pivot?: Point
  /** Visible frames waiting for a stored picture reserve their place in the boot queue. */
  pendingPictures?: ReadonlySet<string>
  /** Durable picture or its lookup in flight: only explicit selection/hover may boot it. */
  pictures?: ReadonlySet<string>
  /** the frames that are mounts: they count against MAX_LIVE_MOUNTS instead of MAX_LIVE_FRAMES, `keep` included */
  mounts?: ReadonlySet<string>
  /** mounts with no picture yet: the ones on the stage boot in turn, in the room `keep` leaves, to have one taken */
  needPicture?: ReadonlySet<string>
  /** the mount focused before this one: it stays live while there is room, so its last state is captured */
  warm?: string | null
  /** the nearest mounts take the room left: the picture is not enough (past 100%, or following a peer's session).
   *  A page then boots only for a frame on the stage, a missing picture or not */
  live?: boolean
  /** the mounts whose page is up: one of them off the stage keeps it, but none boots there */
  held?: ReadonlySet<string>
}

export function isOnStage(
  f: { x: number; y: number; width: number; height: number },
  viewport: { x: number; y: number; zoom: number },
  stage: { width: number; height: number },
): boolean {
  const left = f.x * viewport.zoom + viewport.x
  const top = f.y * viewport.zoom + viewport.y
  return (
    left < stage.width && left + f.width * viewport.zoom > 0 && top < stage.height && top + f.height * viewport.zoom > 0
  )
}

/** Ids of the frames that should hold an iframe: those whose screen rect is
 *  within MARGIN stages of the stage and at least MIN_LIVE_WIDTH wide, the
 *  MAX_LIVE_FRAMES nearest the stage centre, plus `keep` (the selection). A mount
 *  at rest shows its picture instead: only `keep`, then the nearest without a
 *  picture (ordered from the pointer), then `warm`, then (`live`) the nearest.
 *  These mounts must be on the stage or already `held` nearby. */
export function framesToMount(
  frames: Box[],
  viewport: View,
  stage: StageSize,
  keep: ReadonlySet<string>,
  { mounts, pictures, needPicture, pendingPictures, pivot, warm, live: wantLive, held }: MountCulling = {},
): Set<string> {
  if (stage.width <= 0 || stage.height <= 0) return new Set(frames.map((f) => f.id))
  const mx = stage.width * MARGIN
  const my = stage.height * MARGIN
  const cx = stage.width / 2
  const cy = stage.height / 2
  const candidates: { id: string; dist: number }[] = []
  const readable: { id: string; dist: number }[] = []
  const previews: Box[] = []
  let warmMount: string | null = null
  const mounted = new Set<string>()
  for (const f of frames) {
    const left = f.x * viewport.zoom + viewport.x
    const top = f.y * viewport.zoom + viewport.y
    const near =
      left < stage.width + mx &&
      left + f.width * viewport.zoom > -mx &&
      top < stage.height + my &&
      top + f.height * viewport.zoom > -my
    /* a hidden frame draws nothing: it takes no live or picture slot from a frame on screen */
    if (keep.has(f.id) || f.hidden) {
      if (keep.has(f.id)) mounted.add(f.id)
      continue
    }
    const dx = left + (f.width * viewport.zoom) / 2 - cx
    const dy = top + (f.height * viewport.zoom) / 2 - cy
    const c = { id: f.id, dist: dx * dx + dy * dy }
    const onStage = isOnStage(f, viewport, stage)
    /* Chrome draws no frame for an isolated mount booting off the stage, so it never signals ready (RC-549). */
    const worthBooting = onStage || (near && held?.has(f.id))
    if (f.id === warm && worthBooting) warmMount = f.id
    if (needPicture?.has(f.id) || (onStage && pendingPictures?.has(f.id))) {
      if (worthBooting) previews.push(f)
    } else if (!near || f.width * viewport.zoom < MIN_LIVE_WIDTH) continue
    else if (!mounts?.has(f.id)) candidates.push(c)
    else if (worthBooting && !pictures?.has(f.id)) readable.push(c)
  }
  const nearest = (list: { id: string; dist: number }[]) => list.sort((a, b) => a.dist - b.dist).map((c) => c.id)
  const queue = mountPictureOrder(previews, viewport, stage, pivot).map((f) => f.id)
  if (warmMount) queue.push(warmMount)
  if (wantLive) queue.push(...nearest(readable))
  const room = MAX_LIVE_MOUNTS - [...mounted].filter((id) => mounts?.has(id)).length
  const booted = [...new Set(queue)]
    .filter((id) => !mounted.has(id))
    .slice(0, Math.max(0, room))
    .filter((id) => !pendingPictures?.has(id))
  for (const id of [...nearest(candidates).slice(0, MAX_LIVE_FRAMES), ...booted]) mounted.add(id)
  return mounted
}
