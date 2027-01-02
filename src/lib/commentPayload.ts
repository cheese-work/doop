import type { CommentAnnotation, SourceRef } from '../../shared/types'
import { FRAME_COMMENT_SELECTOR } from '../../shared/comments'

/** What a Comment-tool click pinned to: the probe's answer (an HTML element, a rendered preview or a mount layer). */
export interface CommentAnchorHit {
  selector: string
  /** the layer selector a mount annotation is sent with, where `selector` is the frame's `body` */
  pinSelector?: string
  elementId?: string
  snippet: string
  point?: { x: number; y: number }
  rect: { x: number; y: number }
  sourceRef?: SourceRef
  /** the box or arrow a mount-frame annotation drew, or the layer it picked */
  annotation?: CommentAnnotation
  mountView?: string
}

export interface CommentPayload {
  selector?: string
  elementId?: string
  snippet: string
  text: string
  x: number
  y: number
  elementOrigin?: { x: number; y: number }
  sourceRef?: SourceRef
  annotation?: CommentAnnotation
  mountView?: string
}

/**
 * The body `POST /api/frames/:id/comments` gets for a pinned click. A native anchor (a `sourceRef`) is not
 * an HTML element: it sends no positional selector or element origin, and carries its own layer selector
 * (`sourceRef.selector`, `mount:<nodeId>`), its snippet and the point. A mount annotation also sends its layer's
 * id path (`pinSelector`, `mount:<rootId> > … > <nodeId>`) as the comment's selector. An HTML element sends its
 * selector and origin so the server can stamp its `data-doop-id`.
 */
export function commentPayload(anchor: CommentAnchorHit, text: string): CommentPayload {
  return {
    ...(anchor.pinSelector ? { selector: anchor.pinSelector } : anchor.sourceRef ? {} : { selector: anchor.selector }),
    ...(anchor.elementId ? { elementId: anchor.elementId } : {}),
    ...(anchor.sourceRef ? { sourceRef: anchor.sourceRef } : {}),
    ...(anchor.annotation ? { annotation: anchor.annotation } : {}),
    ...(anchor.mountView ? { mountView: anchor.mountView } : {}),
    snippet: anchor.snippet,
    text,
    x: anchor.point?.x ?? anchor.rect.x,
    y: anchor.point?.y ?? anchor.rect.y,
    ...(anchor.sourceRef ? {} : { elementOrigin: { x: anchor.rect.x, y: anchor.rect.y } }),
  }
}

/** A click on no element or layer: the comment goes on the frame at the point (design px). */
export function frameCommentAnchor(point: { x: number; y: number }): CommentAnchorHit {
  return { selector: FRAME_COMMENT_SELECTOR, snippet: '', rect: point, point }
}
