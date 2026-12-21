/* Designer annotations on a mount frame (CHE-12867): a layer, a
   rectangle callout or an arrow, each resolved against the layers the mount
   reports so a comment carries exact coordinates and the Kotlin source of
   what it points at. Pure geometry — the gestures live in FrameView and
   MountAnnotations.tsx. Coordinates are the frame's design px. */

import { FRAME_COMMENT_SELECTOR, MAX_OVERLAPPING_NODES } from '../../shared/comments'
import { unrotatePoint } from '../../shared/frameRotation'
import type { AnnotatedNode, CommentAnnotation, Frame, SourceRef } from '../../shared/types'
import { findMountNode, mountPathSelector, mountSelector, type MountBounds, type MountNode } from './neutralMountBridge'

export interface Pt {
  x: number
  y: number
}

/** A drag shorter than this many screen px is a click, not a callout. */
export const ANNOTATION_DRAG_PX = 8

/** What the pointer did on a mount frame, before it is resolved against the layers. */
export type AnnotationGesture =
  /** `nodeId`: the layer is already chosen (selected), the point is only where the pin goes */
  { kind: 'layer'; at: Pt; nodeId?: string } | { kind: 'rect'; rect: MountBounds } | { kind: 'arrow'; from: Pt; to: Pt }

/** A resolved gesture: the annotation to store, and where its comment pin sits. */
export interface AnnotationDraft {
  annotation?: CommentAnnotation
  point: Pt
  /** the composer's badge: what the comment is about */
  label: string
  /** the layer the comment is pinned to: the clicked layer, the arrow's target, or the box's best match;
   *  absent when no layer is involved (a plain frame pin) */
  node?: MountNode
  /** the comment's selector: `node`'s id path from the root (`mount:<rootId> > … > <nodeId>`), else the frame-wide `body` */
  selector: string
  /** `node`'s Kotlin source (`File.kt:line`), when the mount named one */
  sourceRef?: SourceRef
  /** the snippet the comment is stored with: the layer's `File.kt:line`, else its name (as a plain
   *  layer comment does), so an agent can find it */
  snippet: string
}

const round = (n: number) => Math.round(n * 100) / 100

export function normalizeRect(a: Pt, b: Pt): MountBounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) }
}

type FrameBox = Pick<Frame, 'x' | 'y' | 'width' | 'height'> & { rotation?: number }

/** A world point as the frame's own design px: the frame's turn undone about its centre. */
export function worldToFrame(p: Pt, frame: FrameBox): Pt {
  return unrotatePoint(
    p,
    { left: frame.x, top: frame.y, width: frame.width, height: frame.height },
    { width: frame.width, height: frame.height },
    frame.rotation ?? 0,
  )
}

/** Is a world point on the frame as it sits on the canvas, turned or not? */
export function worldPointInFrame(p: Pt, frame: FrameBox): boolean {
  const at = worldToFrame(p, frame)
  return at.x >= 0 && at.y >= 0 && at.x <= frame.width && at.y <= frame.height
}

/** The box a Rectangle drag (world px, its two opposite corners) calls out on a frame, in the
 *  frame's design px: both corners are turned back into the frame, then clipped to it. */
export function rectOnFrame(corner: Pt, opposite: Pt, frame: FrameBox): MountBounds {
  return normalizeRect(
    clampToFrame(worldToFrame(corner, frame), frame),
    clampToFrame(worldToFrame(opposite, frame), frame),
  )
}

/** Pull a point into the frame, so a drag that leaves it still ends on its edge. */
export function clampToFrame(p: Pt, frame: Pick<Frame, 'width' | 'height'>): Pt {
  return { x: Math.min(Math.max(p.x, 0), frame.width), y: Math.min(Math.max(p.y, 0), frame.height) }
}

/** Screen distance a drag covered, given the camera zoom the design px sit under. */
export function dragDistancePx(a: Pt, b: Pt, zoom: number): number {
  return Math.hypot(b.x - a.x, b.y - a.y) * zoom
}

function touches(box: MountBounds, rect: MountBounds): boolean {
  return (
    box.x < rect.x + rect.width &&
    box.x + box.width > rect.x &&
    box.y < rect.y + rect.height &&
    box.y + box.height > rect.y
  )
}

function contains(box: MountBounds, p: Pt): boolean {
  return p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height
}

/** The deepest, topmost layer under a point: later siblings paint over earlier ones. */
export function deepestMountNodeAt(nodes: readonly MountNode[], p: Pt): MountNode | null {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!
    if (!contains(node.bounds, p)) continue
    return deepestMountNodeAt(node.children, p) ?? node
  }
  return null
}

/** `File.kt:42` (or `path/File.kt:42:7`) → its file and 1-based line; null when it names no line. */
export function parseMountSourceRef(ref: string | undefined): { file: string; line: number } | null {
  const m = /^(.+?):(\d+)(?::\d+)?$/.exec(ref?.trim() ?? '')
  const line = m ? Number(m[2]) : 0
  return m && line >= 1 ? { file: m[1]!, line } : null
}

/** The structured native source reference of a layer, with the `mount:<nodeId>` selector the layer is
 *  pinned by; undefined when the mount named no `File.kt:line`. */
export function mountNodeSourceRef(node: MountNode, frame: Pick<Frame, 'width' | 'height'>): SourceRef | undefined {
  const at = parseMountSourceRef(node.sourceRef)
  if (!at) return undefined
  const imageWidthPx = Math.max(1, Math.round(frame.width))
  const imageHeightPx = Math.max(1, Math.round(frame.height))
  const left = Math.min(Math.max(0, Math.floor(node.bounds.x)), imageWidthPx - 1)
  const top = Math.min(Math.max(0, Math.floor(node.bounds.y)), imageHeightPx - 1)
  const right = Math.min(imageWidthPx, Math.max(left + 1, Math.ceil(node.bounds.x + node.bounds.width)))
  const bottom = Math.min(imageHeightPx, Math.max(top + 1, Math.ceil(node.bounds.y + node.bounds.height)))
  return {
    file: at.file,
    line: at.line,
    composable: node.name || node.kind || node.id,
    nodeId: node.id,
    boundsPx: { left, top, right, bottom },
    imageWidthPx,
    imageHeightPx,
    selector: mountSelector(node.id),
  }
}

function annotatedNode(node: MountNode, frame: Pick<Frame, 'width' | 'height'>): AnnotatedNode {
  const sourceRef = mountNodeSourceRef(node, frame)
  return { nodeId: node.id, name: node.name, ...(sourceRef ? { sourceRef } : {}) }
}

/** Every layer the box touches, in document order, outermost first. */
export function overlappingMountNodes(
  nodes: readonly MountNode[],
  rect: MountBounds,
  frame: Pick<Frame, 'width' | 'height'>,
): AnnotatedNode[] {
  const found: AnnotatedNode[] = []
  const visit = (list: readonly MountNode[]) => {
    for (const node of list) {
      if (found.length >= MAX_OVERLAPPING_NODES) return
      if (!touches(node.bounds, rect)) continue
      found.push(annotatedNode(node, frame))
      visit(node.children)
    }
  }
  visit(nodes)
  return found
}

function layerAnnotation(node: MountNode, frame: Pick<Frame, 'width' | 'height'>): CommentAnnotation {
  const sourceRef = mountNodeSourceRef(node, frame)
  const { x, y, width, height } = node.bounds
  return {
    kind: 'layer',
    nodeId: node.id,
    label: node.name,
    bounds: { x: round(x), y: round(y), width: round(width), height: round(height) },
    ...(sourceRef ? { sourceRef } : {}),
  }
}

function area(box: MountBounds): number {
  return box.width * box.height
}

/** How much of two boxes is shared: intersection over union, 0 when they do not touch. */
function overlapRatio(a: MountBounds, b: MountBounds): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  if (w <= 0 || h <= 0) return 0
  const shared = w * h
  return shared / (area(a) + area(b) - shared)
}

/** The layer a box is about: the one it covers best (a deeper layer winning a tie), so a box drawn around a
 *  button names the button and not the screen behind it. A layer with a Kotlin source beats one without. */
export function bestMatchingMountNode(nodes: readonly MountNode[], rect: MountBounds): MountNode | null {
  let best: MountNode | null = null
  let bestKey: [number, number] = [-1, -1]
  const visit = (list: readonly MountNode[]) => {
    for (const node of list) {
      if (!touches(node.bounds, rect)) continue
      const key: [number, number] = [parseMountSourceRef(node.sourceRef) ? 1 : 0, overlapRatio(node.bounds, rect)]
      if (key[0] > bestKey[0] || (key[0] === bestKey[0] && key[1] >= bestKey[1])) {
        best = node
        bestKey = key
      }
      visit(node.children)
    }
  }
  visit(nodes)
  return best
}

/** The annotation a gesture makes on a frame's current layers, and where its pin goes.
 *  A click on bare frame (no layer under it) makes a plain frame pin: no annotation. */
export function resolveAnnotation(
  gesture: AnnotationGesture,
  nodes: readonly MountNode[],
  frame: Pick<Frame, 'width' | 'height'>,
): AnnotationDraft {
  /* the comment's own pin: the layer it is about, by its id path from the root, and that layer's Kotlin */
  const pinned = (node: MountNode | null | undefined) => ({
    ...(node ? { node } : {}),
    selector: node ? mountPathSelector(nodes, node.id) : FRAME_COMMENT_SELECTOR,
    ...(node && mountNodeSourceRef(node, frame) ? { sourceRef: mountNodeSourceRef(node, frame) } : {}),
  })
  if (gesture.kind === 'layer') {
    const node = (gesture.nodeId ? findMountNode(nodes, gesture.nodeId) : null) ?? deepestMountNodeAt(nodes, gesture.at)
    const point = { x: round(gesture.at.x), y: round(gesture.at.y) }
    return node
      ? {
          annotation: layerAnnotation(node, frame),
          point,
          label: node.name,
          snippet: node.sourceRef || node.name,
          ...pinned(node),
        }
      : { point, label: '', snippet: '', ...pinned(null) }
  }
  if (gesture.kind === 'rect') {
    const rect = {
      x: round(gesture.rect.x),
      y: round(gesture.rect.y),
      width: round(gesture.rect.width),
      height: round(gesture.rect.height),
    }
    const overlappingNodes = overlappingMountNodes(nodes, rect, frame)
    const label = overlappingNodes.length === 1 ? overlappingNodes[0]!.name : `${overlappingNodes.length} layers`
    const best = bestMatchingMountNode(nodes, rect)
    return {
      annotation: { kind: 'rect', rect, overlappingNodes },
      point: { x: rect.x, y: rect.y },
      label,
      snippet: best?.sourceRef || label,
      ...pinned(best),
    }
  }
  const from = { x: round(gesture.from.x), y: round(gesture.from.y) }
  const to = { x: round(gesture.to.x), y: round(gesture.to.y) }
  const target = deepestMountNodeAt(nodes, to)
  return {
    annotation: { kind: 'arrow', from, to, ...(target ? { targetNode: annotatedNode(target, frame) } : {}) },
    point: from,
    label: target?.name ?? '',
    snippet: target ? target.sourceRef || target.name : '',
    ...pinned(target),
  }
}

/** The arrowhead's three corners: tip at `to`, `size` long, `spread` radians either side of the shaft. */
export function arrowHead(from: Pt, to: Pt, size: number, spread = Math.PI / 7): [Pt, Pt, Pt] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const wing = (side: number): Pt => ({
    x: to.x - size * Math.cos(angle + side * spread),
    y: to.y - size * Math.sin(angle + side * spread),
  })
  return [to, wing(1), wing(-1)]
}
