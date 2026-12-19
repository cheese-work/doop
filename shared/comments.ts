import { z } from 'zod'
import type { CommentAnnotation, CommentResolution, ElementComment, SourceRef } from './types.ts'

export const BoundsPxSchema = z
  .object({
    left: z.number().int().nonnegative(),
    top: z.number().int().nonnegative(),
    right: z.number().int().positive(),
    bottom: z.number().int().positive(),
  })
  .superRefine((b, ctx) => {
    if (b.left >= b.right) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'boundsPx.left must be < boundsPx.right', path: ['left'] })
    }
    if (b.top >= b.bottom) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'boundsPx.top must be < boundsPx.bottom', path: ['top'] })
    }
  })

export const SourceRefSchema: z.ZodType<SourceRef> = z
  .object({
    file: z.string().trim().min(1),
    line: z.number().int().min(1),
    composable: z.string().trim().min(1),
    nodeId: z.string().trim().min(1),
    boundsPx: BoundsPxSchema,
    imageWidthPx: z.number().int().min(1),
    imageHeightPx: z.number().int().min(1),
    selector: z.string().trim().min(1).max(500).optional(),
  })
  .superRefine((ref, ctx) => {
    if (ref.boundsPx.right > ref.imageWidthPx) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'boundsPx.right must be <= imageWidthPx',
        path: ['boundsPx', 'right'],
      })
    }
    if (ref.boundsPx.bottom > ref.imageHeightPx) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'boundsPx.bottom must be <= imageHeightPx',
        path: ['boundsPx', 'bottom'],
      })
    }
  })

/** Validate an optional source reference payload; returns undefined when omitted. */
export function parseOptionalSourceRef(
  value: unknown,
): { ok: true; value: SourceRef | undefined } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, value: undefined }
  const parsed = SourceRefSchema.safeParse(value)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'invalid sourceRef' }
  }
  return { ok: true, value: parsed.data }
}

const Coord = z.number().finite()
const Point = z.object({ x: Coord, y: Coord })
const Box = z.object({ x: Coord, y: Coord, width: Coord.nonnegative(), height: Coord.nonnegative() })
const AnnotatedNodeSchema = z.object({
  nodeId: z.string().trim().min(1).max(500),
  name: z.string().max(500),
  sourceRef: SourceRefSchema.optional(),
})

/** Most layers a rectangle annotation lists: the mount bridge reports at most 5000 layers
 *  (MAX_NODES in neutralMountBridge), and a box over a whole screen touches every one. */
export const MAX_OVERLAPPING_NODES = 5000

export const CommentAnnotationSchema: z.ZodType<CommentAnnotation> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('layer'),
    nodeId: z.string().trim().min(1).max(500),
    label: z.string().max(500),
    bounds: Box.optional(),
    sourceRef: SourceRefSchema.optional(),
  }),
  z.object({
    kind: z.literal('rect'),
    rect: Box,
    overlappingNodes: z.array(AnnotatedNodeSchema).max(MAX_OVERLAPPING_NODES),
  }),
  z.object({ kind: z.literal('arrow'), from: Point, to: Point, targetNode: AnnotatedNodeSchema.optional() }),
])

/** Validate an optional annotation payload; returns undefined when omitted. */
export function parseOptionalAnnotation(
  value: unknown,
): { ok: true; value: CommentAnnotation | undefined } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: undefined }
  const parsed = CommentAnnotationSchema.safeParse(value)
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'invalid annotation' }
  return { ok: true, value: parsed.data }
}

/** A comment pinned to a point on the canvas rather than to an element. */
export type CanvasComment = ElementComment & { frameId?: undefined; pageId: string; x: number; y: number }

export function isCanvasComment(c: ElementComment): c is CanvasComment {
  return c.frameId === undefined && c.pageId !== undefined && c.x !== undefined && c.y !== undefined
}

/** Comments kept per canvas, in memory on the server and in the client store; older ones live only in the table. */
export const COMMENT_WINDOW = 100

/** Drop the oldest entries of a newest-first list beyond the window, never those of the thread rooted at `keepRootId`. */
export function trimComments(list: ElementComment[], keepRootId?: string) {
  for (let i = list.length - 1; i >= 0 && list.length > COMMENT_WINDOW; i--) {
    const c = list[i]!
    if (keepRootId && (c.id === keepRootId || c.parentId === keepRootId)) continue
    list.splice(i, 1)
  }
}

/** What the frame runtime answers for a click on the frame's own background,
 *  where no element sits under the pointer; the server reads it, like an
 *  empty selector, as "no element": the comment goes on the frame at the point. */
export const FRAME_COMMENT_SELECTOR = 'body'

/** The selector of a comment pinned to a layer of a live mount (`mount:<nodeId>`, `MOUNT_SELECTOR_PREFIX` in the
 *  client): a native anchor, so there is no HTML element for the server to stamp. */
export function isMountLayerSelector(selector: string): boolean {
  return selector.startsWith('mount:')
}

/** A comment on one element inside a frame, found again by its `data-doop-id`. */
export type ElementAnchoredComment = ElementComment & { frameId: string; elementId: string }

export function isElementComment(c: ElementComment): c is ElementAnchoredComment {
  return c.frameId !== undefined && c.elementId !== undefined
}

/** A comment on a frame as a whole, pinned at the point clicked (design px
 *  from the frame's top-left): a Comment-tool click on the frame's own
 *  background, where no element sits under the pointer. */
export type FrameComment = ElementComment & { frameId: string; elementId?: undefined; x: number; y: number }

export function isFrameComment(c: ElementComment): c is FrameComment {
  return c.frameId !== undefined && c.elementId === undefined && c.x !== undefined && c.y !== undefined
}

/** Where a thread is pinned after a move. On a frame, `selector` is the
 *  positional path of the element under the pointer in the live document
 *  (the server stamps its `data-doop-id` from it), `elementId` the id it
 *  already carries if any, and the point is where the pin was let go. `elementOrigin` records
 *  the element top-left then, so a later move can fall back to its new top-left. Off every frame it is
 *  a page and a world point. The root and every reply take the new anchor
 *  together, so a thread never straddles two. */
export type CommentAnchorInput =
  | {
      frameId: string
      selector?: string
      elementId?: string
      snippet?: string
      x: number
      y: number
      elementOrigin?: { x: number; y: number }
      sourceRef?: SourceRef
    }
  | { pageId: string; x: number; y: number }

/** Whether a dropped anchor is where the thread already sits: the same
 *  element and placement, or a frame-wide or canvas pin at the same point. */
export function sameCommentAnchor(c: ElementComment, anchor: CommentAnchorInput): boolean {
  if ('frameId' in anchor) {
    if (c.frameId !== anchor.frameId) return false
    if (anchor.selector || anchor.elementId)
      return (
        c.elementId !== undefined &&
        c.elementId === anchor.elementId &&
        c.x === anchor.x &&
        c.y === anchor.y &&
        c.elementOrigin?.x === anchor.elementOrigin?.x &&
        c.elementOrigin?.y === anchor.elementOrigin?.y
      )
    return c.elementId === undefined && c.x === anchor.x && c.y === anchor.y
  }
  return c.frameId === undefined && c.pageId === anchor.pageId && c.x === anchor.x && c.y === anchor.y
}

/** Keep the clicked point while the element stays put. Missing elements hide
 * their pins; older comments and moved elements use the current top-left. */
export function elementCommentPosition(
  comment: ElementComment,
  origin: { x: number; y: number } | null | undefined,
): { x: number; y: number } | null {
  if (!origin) return null
  if (
    comment.x !== undefined &&
    comment.y !== undefined &&
    comment.elementOrigin &&
    Math.abs(origin.x - comment.elementOrigin.x) < 0.5 &&
    Math.abs(origin.y - comment.elementOrigin.y) < 0.5
  )
    return { x: comment.x, y: comment.y }
  return { x: origin.x, y: origin.y }
}

/** The longest ref and note a resolution keeps. */
export const MAX_RESOLUTION_REF = 200
export const MAX_RESOLUTION_NOTE = 280

/** What a resolve call records besides who and when. */
export interface CommentResolutionInput {
  resolution: CommentResolution
  resolutionRef?: string
  resolutionNote?: string
}

/**
 * Read the body of `POST /api/comments/:id/resolve` (CHE-9308 S4). No body, or
 * an empty one, resolves without a reason (`value` undefined, as MCP
 * `resolve_comment` does). `addressed` needs a `ref`, `wont_fix` a one-line
 * `note`, `moved` a `ref` (a Multica issue key); anything else is an error.
 */
export function parseResolveBody(
  body: unknown,
): { ok: true; value?: CommentResolutionInput } | { ok: false; error: string } {
  if (body === undefined || body === null) return { ok: true }
  if (typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'body must be an object' }
  const { reason, ref, note, ...rest } = body as Record<string, unknown>
  if (Object.keys(rest).length) return { ok: false, error: `unknown field ${Object.keys(rest)[0]}` }
  if (reason === undefined && ref === undefined && note === undefined) return { ok: true }
  if (reason !== 'addressed' && reason !== 'wont_fix' && reason !== 'moved')
    return { ok: false, error: "reason must be 'addressed', 'wont_fix' or 'moved'" }
  const text = (v: unknown, max: number, what: string): string | { error: string } => {
    if (typeof v !== 'string' || !v.trim()) return { error: `${what} is required for ${reason}` }
    const t = v.trim()
    if (t.length > max) return { error: `${what} is over ${max} characters` }
    if (/[\r\n]/.test(t)) return { error: `${what} must be one line` }
    return t
  }
  if (reason === 'wont_fix') {
    const n = text(note, MAX_RESOLUTION_NOTE, 'note')
    return typeof n === 'string' ? { ok: true, value: { resolution: reason, resolutionNote: n } } : { ok: false, ...n }
  }
  const r = text(ref, MAX_RESOLUTION_REF, 'ref')
  return typeof r === 'string' ? { ok: true, value: { resolution: reason, resolutionRef: r } } : { ok: false, ...r }
}
