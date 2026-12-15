/* Designer annotations on a mount frame (CHE-12867): the surface that
   takes a Comment-tool drag or an Arrow-tool drag, and the callout shapes
   drawn over the frame for the comments that carry one. Neither writes to the
   frame's HTML — a callout is an overlay on the chrome, stored on the comment. */

import { useEffect, useRef, useState } from 'react'
import type { ElementComment, Frame } from '../../shared/types'
import { cn } from '@/lib/utils'
import {
  ANNOTATION_DRAG_PX,
  arrowHead,
  clampToFrame,
  dragDistancePx,
  normalizeRect,
  type AnnotationGesture,
  type Pt,
} from '../lib/mountAnnotations'
import { resolvePointerAction } from '../lib/tools'
import { useStore } from '../lib/store'

const CALLOUT = 'var(--brand, #3c82f6)'

/** The pointer layer over a mount frame while the Comment or Arrow tool is active.
 *  Comment: a click picks the layer under it, a drag boxes a region. Arrow: a drag
 *  from tail to tip. The result goes up as a gesture; the frame resolves it. */
export function MountAnnotationSurface({
  frame,
  tool,
  toDesign,
  onGesture,
}: {
  frame: Frame
  tool: 'comment' | 'arrow'
  /** client px → the frame's design px */
  toDesign: (clientX: number, clientY: number, el: HTMLElement) => Pt
  onGesture: (gesture: AnnotationGesture) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<{ from: Pt; to: Pt } | null>(null)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const s = useStore.getState()
    /* a pan (Hand, space held, middle button) is the Stage's */
    if (
      !e.isPrimary ||
      resolvePointerAction({
        tool,
        target: 'frame',
        button: e.button,
        pointerType: e.pointerType,
        spaceHeld: s.panMode,
      }) === 'pan'
    )
      return
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    stop.current?.()
    /* another frame holds an unsent note: it comes back, and this gesture does not start */
    if (s.refocusHeldDraft(frame.id)) return
    if (!s.selectedIds.includes(frame.id)) s.select(frame.id)
    const el = e.currentTarget
    const at = (ev: { clientX: number; clientY: number }) => clampToFrame(toDesign(ev.clientX, ev.clientY, el), frame)
    const from = at(e)
    const zoom = () => useStore.getState().viewport.zoom
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      /* a synthetic or already-released pointer: the window listeners still follow it */
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      const to = at(ev)
      setDrag(dragDistancePx(from, to, zoom()) >= ANNOTATION_DRAG_PX ? { from, to } : null)
    }
    const end = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key, true)
      stop.current = null
      setDrag(null)
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      const to = at(ev)
      end()
      const dragged = dragDistancePx(from, to, zoom()) >= ANNOTATION_DRAG_PX
      if (tool === 'comment')
        onGesture(dragged ? { kind: 'rect', rect: normalizeRect(from, to) } : { kind: 'layer', at: from })
      else if (dragged) onGesture({ kind: 'arrow', from, to })
    }
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId === e.pointerId) end()
    }
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.stopPropagation()
      end()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key, true)
    stop.current = end
  }

  return (
    <div
      ref={ref}
      data-testid="mount-annotation-surface"
      data-tool={tool}
      className="absolute inset-0 z-[1]"
      onPointerDown={onPointerDown}
    >
      {drag && (
        <AnnotationShape
          frame={frame}
          annotation={
            tool === 'comment'
              ? { kind: 'rect', rect: normalizeRect(drag.from, drag.to), overlappingNodes: [] }
              : { kind: 'arrow', from: drag.from, to: drag.to }
          }
          draft
        />
      )}
    </div>
  )
}

type Shape = Extract<NonNullable<ElementComment['annotation']>, { kind: 'rect' | 'arrow' }>

/** One callout over the frame, in design px: a crisp box, or a shaft with a head at its tip. */
export function AnnotationShape({
  frame,
  annotation,
  highlighted = false,
  draft = false,
  id,
}: {
  frame: Frame
  annotation: Shape
  highlighted?: boolean
  draft?: boolean
  id?: string
}) {
  const zoom = useStore((s) => s.viewport.zoom)
  /* screen-constant strokes and head, like every other piece of chrome */
  const stroke = (highlighted ? 3 : 2) / zoom
  return (
    <svg
      data-testid={draft ? `mount-annotation-draft-${annotation.kind}` : `mount-annotation-${annotation.kind}`}
      data-comment-id={id}
      data-highlighted={highlighted ? '' : undefined}
      className={cn('pointer-events-none absolute inset-0 overflow-visible', draft && 'z-[5]')}
      width="100%"
      height="100%"
      viewBox={`0 0 ${frame.width} ${frame.height}`}
    >
      {annotation.kind === 'rect' ? (
        <rect
          x={annotation.rect.x}
          y={annotation.rect.y}
          width={annotation.rect.width}
          height={annotation.rect.height}
          fill={CALLOUT}
          fillOpacity={highlighted || draft ? 0.14 : 0.06}
          stroke={CALLOUT}
          strokeWidth={stroke}
        />
      ) : (
        <g stroke={CALLOUT} strokeWidth={stroke} strokeLinecap="round" fill={CALLOUT}>
          <line x1={annotation.from.x} y1={annotation.from.y} x2={annotation.to.x} y2={annotation.to.y} />
          <polygon
            points={arrowHead(annotation.from, annotation.to, 14 / zoom)
              .map((p) => `${p.x},${p.y}`)
              .join(' ')}
            strokeLinejoin="round"
          />
          <circle cx={annotation.from.x} cy={annotation.from.y} r={3 / zoom} />
        </g>
      )}
    </svg>
  )
}

/** The persisted callouts of a frame's open threads. A resolved thread is not
 *  in `comments` (the frame lists only unresolved roots), so its callout is
 *  gone with it. `shown` is the comments view option alone: with comments
 *  hidden no saved callout draws, whatever tool or thread is active. */
export function MountAnnotationOverlays({
  frame,
  comments,
  shown,
  openId,
  hoverId,
}: {
  frame: Frame
  comments: ElementComment[]
  shown: boolean
  openId: string | null
  hoverId: string | null
}) {
  return (
    <>
      {comments.map((c) => {
        const a = c.annotation
        if (!shown || !a || a.kind === 'layer' || c.resolvedAt) return null
        return (
          <AnnotationShape
            key={c.id}
            id={c.id}
            frame={frame}
            annotation={a}
            highlighted={openId === c.id || hoverId === c.id}
          />
        )
      })}
    </>
  )
}
