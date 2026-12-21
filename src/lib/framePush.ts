/**
 * When a frame grows wider (a mounted screen switched from a phone width to a tablet width), the frames beside it on
 * its row move away just enough to keep the space they had, as two like magnetic poles push apart: a neighbour that
 * was close keeps its gap, one far away moves only if the frame would come nearer than `maxGap`, and a pushed frame
 * pushes the next one along. Shrinking moves nothing. Locked, hidden and rotated frames stay where they are, and so
 * does everything beyond them.
 */

export interface PushBox {
  id: string
  x: number
  y: number
  width: number
  height: number
  /** never moved, and stops the push behind it */
  fixed?: boolean
}

/** a neighbour further away than this keeps only this much room once the frame reaches it */
export const PUSH_MAX_GAP = 120

const overlapsRow = (a: PushBox, b: PushBox) => a.y < b.y + b.height && b.y < a.y + a.height

/**
 * New x for each frame the resize pushes, by id. `before` and `after` are the resized frame's boxes; `others` are the
 * other frames on its page. Growth on the right pushes frames to the right; growth on the left pushes frames to the left.
 */
export function pushApart(
  before: PushBox,
  after: PushBox,
  others: readonly PushBox[],
  maxGap = PUSH_MAX_GAP,
): Map<string, number> {
  const moves = new Map<string, number>()
  const row = others.filter((o) => o.id !== before.id && overlapsRow(o, after))
  const grewRight = after.x + after.width - (before.x + before.width)
  if (grewRight > 0) {
    /* left to right: each frame keeps its gap to whatever was on its left before */
    const right = row.filter((o) => o.x >= before.x + before.width).sort((a, b) => a.x - b.x)
    let oldEdge = before.x + before.width
    let newEdge = after.x + after.width
    for (const o of right) {
      const gap = o.x - oldEdge
      const want = newEdge + Math.min(gap, maxGap)
      if (o.fixed || want <= o.x) break
      moves.set(o.id, want)
      oldEdge = o.x + o.width
      newEdge = want + o.width
    }
  }
  const grewLeft = before.x - after.x
  if (grewLeft > 0) {
    const left = row.filter((o) => o.x + o.width <= before.x).sort((a, b) => b.x + b.width - (a.x + a.width))
    let oldEdge = before.x
    let newEdge = after.x
    for (const o of left) {
      const gap = oldEdge - (o.x + o.width)
      const want = newEdge - Math.min(gap, maxGap) - o.width
      if (o.fixed || want >= o.x) break
      moves.set(o.id, want)
      oldEdge = o.x
      newEdge = want
    }
  }
  return moves
}

/** A quick start that runs a little past the target and settles back: the push of a like pole. */
export function pushEase(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const c = t
  /* easeOutBack with a small overshoot */
  const s = 1.2
  return 1 + (s + 1) * Math.pow(c - 1, 3) + s * Math.pow(c - 1, 2)
}

export const PUSH_DURATION_MS = 320
