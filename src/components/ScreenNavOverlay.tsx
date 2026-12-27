import { useEffect, useMemo, useState, type PointerEvent as Press } from 'react'
import type { Frame } from '../../shared/types'
import * as nav from '../../shared/screenNav'
import { useStore } from '../lib/store'
import { usePageCanvas } from '../lib/pages'
import { usePaper } from '../lib/paper'
import { Pressable } from './ui/pressable'

/* below this zoom a chip's words are too small to read */
const READABLE_ZOOM = 0.5
/* a screen drawn narrower than this has room for the number alone */
const ARROW_WIDTH = 48
/* screen pixels in from an edge that a node on a stem reaches */
const NODE_REACH = 36

/* a middle press is the stage's pan */
const keep = (e: Press) => void (e.button === 0 && e.stopPropagation())
const go = (frameId: string) => useStore.getState().requestFocusFrame(frameId)

function useHovered(frames: Frame[]): string | null {
  const [hovered, setHovered] = useState<string | null>(null)
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const stage = document.querySelector('.stage')?.getBoundingClientRect()
      const { x: vx, y: vy, zoom } = useStore.getState().viewport
      const x = (e.clientX - (stage?.left ?? 0) - vx) / zoom
      const y = (e.clientY - (stage?.top ?? 0) - vy) / zoom
      const under = frames.find((f) => x >= f.x && x <= f.x + f.width && y >= f.y && y <= f.y + f.height)
      setHovered(under?.id ?? null)
    }
    window.addEventListener('pointermove', move)
    return () => window.removeEventListener('pointermove', move)
  }, [frames])
  return hovered
}

export function ScreenNavOverlay() {
  const canvas = usePageCanvas()
  const zoom = useStore((s) => s.viewport.zoom)
  /* a page with its own colour takes its ink from that colour, not from the theme */
  const paper = usePaper()
  const ink = !paper.background ? 'text-ink' : paper.tone === 'dark' ? 'text-white' : 'text-black'
  const selectedIds = useStore((s) => s.selectedIds)
  /* only Select takes the pointer: a comment or a pan must reach what is under a control */
  const hit = useStore((s) => (s.tool === 'select' && !s.panMode ? 'pointer-events-auto' : 'pointer-events-none'))
  const [open, setOpen] = useState<string | null>(null)
  const frames = useMemo(() => (canvas?.frames ?? []).filter((f) => !f.hidden), [canvas])
  const tables = useMemo(() => {
    const out = new Map<string, nav.ScreenNav>()
    for (const f of frames) {
      const table = nav.readScreenNav(f.html)
      if (table) out.set(f.id, table)
    }
    return out
  }, [frames])
  const view = useMemo(() => nav.defaultView(frames, tables, 1 / zoom), [frames, tables, zoom])
  const hovered = useHovered(frames)
  const focus = useMemo(() => new Set(hovered ? [hovered] : selectedIds), [hovered, selectedIds])
  const focused = useMemo(() => nav.focusArrows(frames, tables, focus), [frames, tables, focus])
  if (!tables.size) return null

  const names = new Map(frames.map((f) => [f.id, f.name]))
  const groups = new Map<string, Frame[]>()
  for (const f of frames) {
    const group = tables.get(f.id)?.group
    if (group) groups.set(group, [...(groups.get(group) ?? []), f])
  }
  const px = 1 / zoom
  /* chips keep off the edges a stem comes in from, or its node would cover them and take their clicks */
  const clearOfStems = ({ id, x, y, width, height }: Frame) => {
    const roots = view.nodes.flatMap((n) => (n.from === id && n.stem ? [n.stem[0]] : []))
    const pad = (rooted: boolean) => (rooted ? Math.max(8, NODE_REACH * px) : undefined)
    return {
      paddingLeft: pad(roots.some((p) => p.x === x)),
      paddingRight: pad(roots.some((p) => p.x === x + width)),
      paddingBottom: pad(roots.some((p) => p.y === y + height)),
    }
  }
  const path = (a: nav.NavArrow, key: string, opacity: number) => (
    <path
      key={key}
      d={nav.curvePath(a.curve)}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5 * px}
      opacity={opacity}
      markerEnd="url(#nav-arrow)"
    />
  )

  return (
    <div data-screen-nav="">
      <svg className="pointer-events-none absolute top-0 left-0 z-[7] overflow-visible text-brand" width={1} height={1}>
        <marker id="nav-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="4" markerHeight="4" orient="auto">
          <path d="M0 0 8 4 0 8Z" fill="currentColor" />
        </marker>
        <g data-nav-main="">{view.arrows.map((a) => path(a, `${a.from} ${a.to}`, focused.length ? 0.15 : 1))}</g>
        {view.nodes.map(
          ({ from, choice, stem }) =>
            stem && (
              <line
                key={`${from} ${choice.question}`}
                x1={stem[0].x}
                y1={stem[0].y}
                x2={stem[1].x}
                y2={stem[1].y}
                stroke="currentColor"
                strokeWidth={1.5 * px}
                opacity={focused.length ? 0.15 : 1}
                data-nav-stem=""
              />
            ),
        )}
        <g data-nav-focus="">{focused.map((a, n) => path(a, `${n}`, 1))}</g>
      </svg>
      {[...groups].map(([title, members]) => {
        const minX = Math.min(...members.map((f) => f.x))
        const top = Math.min(...members.map((f) => f.y))
        /* 7px a letter is what a semibold label takes, near enough to miss an arrow by */
        const left = minX + nav.titleLeft(view.arrows, minX, top, title.length * 7, px)
        return (
          <div
            key={title}
            className={`${ink} pointer-events-none absolute z-[7] origin-bottom-left truncate text-label font-semibold`}
            style={{
              left,
              top: top - 24 * px,
              maxWidth: (Math.max(...members.map((f) => f.x + f.width)) - left) * zoom,
              transform: `translateY(-100%) scale(${px})`,
            }}
            data-nav-group=""
          >
            {title}
          </div>
        )
      })}
      {frames.map((frame) => {
        const { id, x, y, width, height } = frame
        return (
          <div
            key={id}
            /* a count hangs from the top: grown from the bottom it would reach the next group's title */
            className={`pointer-events-none absolute z-[7] flex ${zoom < READABLE_ZOOM ? 'flex-wrap' : 'flex-wrap-reverse'} content-start justify-end gap-1 p-2`}
            style={{ left: x, top: y, width, height, ...(zoom < READABLE_ZOOM ? {} : clearOfStems(frame)) }}
          >
            {zoom < READABLE_ZOOM
              ? view.chips.has(id) && (
                  <Pressable
                    layout="inline"
                    className={`${hit} origin-top-right rounded-pill bg-brand ${width * zoom < ARROW_WIDTH ? 'px-1' : 'px-2'} text-label text-white`}
                    style={{ transform: `scale(${px})` }}
                    aria-label={`${view.chips.get(id)!.length} links from ${names.get(id)}`}
                    onPointerDown={keep}
                    onClick={() => go(id)}
                    data-nav-count=""
                  >
                    {width * zoom < ARROW_WIDTH ? '' : '→ '}
                    {view.chips.get(id)!.length}
                  </Pressable>
                )
              : view.chips.get(id)?.map((c, n) => (
                  <Pressable
                    key={n}
                    layout="inline"
                    className={`${hit} rounded-pill bg-brand px-3 py-1 text-heading text-white`}
                    onPointerDown={keep}
                    onClick={() => go(c.to)}
                    data-nav-chip=""
                  >
                    → {c.label ?? names.get(c.to)}
                  </Pressable>
                ))}
          </div>
        )
      })}
      {view.nodes.map(({ from, choice, at }) => {
        const key = `${from} ${choice.question}`
        return (
          <div
            key={key}
            className={`${hit} absolute z-[8] size-0`}
            style={{ left: at.x, top: at.y, transform: `scale(${px})` }}
            onPointerDown={keep}
          >
            <Pressable
              layout="inline"
              className="absolute size-4 -translate-1/2 rotate-45 rounded-tag border-2 border-surface bg-brand"
              title={choice.question}
              aria-label={choice.question}
              aria-expanded={open === key}
              onClick={() => setOpen(open === key ? null : key)}
              data-nav-node=""
            />
            {open === key && (
              <div className="absolute top-3 left-0 w-max max-w-72 -translate-x-1/2 rounded-card bg-surface p-1 text-label text-ink shadow-pop">
                <div className="px-2 py-1 font-semibold">{choice.question}</div>
                {choice.options.map((o, n) => (
                  <Pressable
                    key={n}
                    className="rounded-row px-2 py-1 hover:bg-paper-deep"
                    onClick={() => {
                      setOpen(null)
                      go(o.to)
                    }}
                    data-nav-option=""
                  >
                    {o.label && `${o.label} `}→ {names.get(o.to)}
                  </Pressable>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
