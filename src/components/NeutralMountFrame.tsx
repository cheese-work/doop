import { useCallback, useEffect, useRef, type CSSProperties } from 'react'
import { useStore } from '../lib/store'
import {
  cancelMountInlineTextEdit,
  commitMountInlineTextEdit,
  detectMountUrl,
  emptyMountState,
  findMountNode,
  installMountBridge,
  registerMountWindow,
  sendToMount,
  setMountEnv,
  setMountPlayback,
  updateMountInlineTextEdit,
  type MountBadge,
  type MountBounds,
  type MountInlineEdit,
} from '../lib/neutralMountBridge'
import { FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY, counterZoom } from '../lib/layoutZoom'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Input } from './ui/input'

/* the canvas's selection blue, shared with the frame's own hover and selection outlines */
const SELECT_BLUE = '#3c82f6'

/** Keep the store's mount entry in step with the frame's HTML: created when the frame declares a mount, dropped when it stops. */
export function useMountDetection(frameId: string, html: string): string | null {
  const url = detectMountUrl(html)
  useEffect(() => {
    installMountBridge()
    const store = useStore.getState()
    const current = store.mountFrames[frameId]
    if (!url) {
      if (current) store.setMountFrame(frameId, null)
      return
    }
    if (current?.url !== url) store.setMountFrame(frameId, emptyMountState(url))
  }, [frameId, url])
  return url
}

/**
 * The live mount: a sandboxed iframe on the declared URL. `register` ties its window to the frame so the
 * bridge can accept its messages (matched on `event.source`) and send to it.
 */
export function NeutralMountFrame({
  frameId,
  url,
  title,
  width,
  height,
  layoutZoom,
  register = true,
  onLoad,
  className,
  style,
}: {
  frameId: string
  url: string
  title: string
  width: number
  height: number
  layoutZoom?: number
  /** False for a second view of the same frame (the player): it plays, and takes no part in the bridge. */
  register?: boolean
  onLoad?: () => void
  className?: string
  style?: CSSProperties
}) {
  const ref = useCallback(
    (el: HTMLIFrameElement | null) => {
      if (register) registerMountWindow(frameId, el?.contentWindow ?? null)
    },
    [frameId, register],
  )
  useEffect(() => {
    if (!register) return
    return () => registerMountWindow(frameId, null)
  }, [frameId, register])
  return (
    <iframe
      ref={ref}
      data-testid="neutral-extension-mount"
      data-mount-frame={frameId}
      title={title}
      src={url}
      sandbox="allow-scripts allow-same-origin allow-forms"
      className={cn('block border-none bg-white', className)}
      onLoad={(e) => {
        if (register) {
          registerMountWindow(frameId, e.currentTarget.contentWindow)
          sendToMount(frameId, { type: 'host:requestTree' })
        }
        onLoad?.()
      }}
      style={{
        width,
        height,
        ...(layoutZoom && !FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY
          ? { zoom: counterZoom(layoutZoom), transform: `scale(${layoutZoom})` }
          : null),
        transformOrigin: '0 0',
        ...style,
      }}
    />
  )
}

/** The mount's badge icon: sanitized path data drawn as inline SVG, with its label as the tooltip. */
export function MountBadgeIcon({ badge, size = 12 }: { badge: MountBadge; size?: number }) {
  return (
    <span
      data-testid="mount-badge"
      title={badge.label}
      aria-label={badge.label}
      role="img"
      className="inline-flex shrink-0 items-center text-ink-faint"
    >
      <svg width={size} height={size} viewBox={badge.viewBox} aria-hidden="true">
        {badge.paths.map((p, i) => (
          <path key={i} d={p.d} fill={p.fill ?? 'currentColor'} stroke={p.stroke ?? 'none'} />
        ))}
      </svg>
    </span>
  )
}

/** The badge of a mounted frame, or nothing. */
export function MountFrameBadge({ frameId, size }: { frameId: string; size?: number }) {
  const badge = useStore((s) => s.mountFrames[frameId]?.badge ?? null)
  return badge ? <MountBadgeIcon badge={badge} size={size} /> : null
}

/**
 * Select / Interact, a compact segmented control that sits inline in the selected frame's header,
 * on the title's baseline. An unselected frame shows nothing.
 */
export function MountModeToggle({ frameId }: { frameId: string }) {
  const interact = useStore((s) => s.mountFrames[frameId]?.interact ?? false)
  const set = (next: boolean) =>
    useStore
      .getState()
      .patchMountFrame(
        frameId,
        next ? { interact: true, hoverId: null, hoverBounds: null, inlineEdit: null } : { interact: false },
      )
  const seg = (active: boolean) =>
    cn(
      'h-4 gap-1 rounded-tag px-1.5 py-0 text-micro leading-none',
      active ? 'bg-sub text-ink' : 'text-ink-faint hover:text-ink-soft',
    )
  return (
    <div
      data-testid="mount-mode-toggle"
      role="group"
      aria-label="Canvas mode"
      className="pointer-events-auto flex h-5 shrink-0 items-center rounded-tag border border-line-soft p-px"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <Button
        variant="bare"
        size="inline"
        data-testid="mount-mode-select"
        aria-pressed={!interact}
        className={seg(!interact)}
        onClick={() => set(false)}
      >
        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
          <path d="M1 1l5.5 2.2-2.2.9-.9 2.2z" fill="currentColor" />
        </svg>
        Select
      </Button>
      <Button
        variant="bare"
        size="inline"
        data-testid="mount-mode-interact"
        aria-pressed={interact}
        className={seg(interact)}
        onClick={() => set(true)}
      >
        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
          <path
            d="M2 4.5V1.5a.8.8 0 011.6 0V4l.4-.1a.7.7 0 011 .5l.1-.1a.7.7 0 011 .6V6a1.5 1.5 0 01-1.5 1.5H4A1.5 1.5 0 012.9 7L1.4 5.3a.6.6 0 01.9-.8z"
            fill="currentColor"
          />
        </svg>
        Interact
      </Button>
    </div>
  )
}

const FONT_SCALES = [0.85, 1, 1.25, 1.5] as const
const PLAYBACK_RATES = [0.25, 0.5, 1] as const

/**
 * Compact neutral Environment & Playback mini-bar for a selected mount frame.
 * Rendered only when `mount:ready.capabilities` advertises `"env"` and/or `"playback"`.
 */
export function MountControlBar({ frameId }: { frameId: string }) {
  const st = useStore((s) => s.mountFrames[frameId])
  if (!st || !st.ready) return null
  const hasEnv = st.capabilities.includes('env')
  const hasPlayback = st.capabilities.includes('playback')
  if (!hasEnv && !hasPlayback) return null

  const pill = (active: boolean) =>
    cn(
      'h-4 rounded-tag px-1.5 py-0 text-micro leading-none tabular-nums',
      active ? 'bg-sub font-medium text-ink' : 'text-ink-faint hover:text-ink-soft',
    )

  return (
    <div
      data-testid="mount-control-bar"
      role="toolbar"
      aria-label="Preview environment and playback"
      className="pointer-events-auto absolute bottom-full left-0 z-[5] flex origin-bottom-left items-center gap-1.5 whitespace-nowrap rounded-control border border-line-soft bg-surface px-1.5 py-1 shadow-float"
      style={{ transform: 'scale(calc(1 / var(--zoom, 1))) translateY(-30px)' }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {hasEnv && (
        <>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-env-theme"
            data-theme={st.env.theme}
            aria-label="Toggle theme"
            aria-pressed={st.env.theme === 'dark'}
            className={cn(pill(st.env.theme === 'dark'), 'gap-1')}
            onClick={() => setMountEnv(frameId, { theme: st.env.theme === 'dark' ? 'light' : 'dark' })}
          >
            {st.env.theme === 'dark' ? (
              <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M9.8 7.7A4.5 4.5 0 014.3 2.2a4.5 4.5 0 105.5 5.5z" fill="currentColor" />
              </svg>
            ) : (
              <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true">
                <circle cx="6" cy="6" r="2.5" fill="currentColor" />
                <path
                  d="M6 1v1.4M6 9.6V11M1 6h1.4M9.6 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              </svg>
            )}
            {st.env.theme === 'dark' ? 'Dark' : 'Light'}
          </Button>
          <div
            data-testid="mount-env-font-scale"
            role="group"
            aria-label="Font scale"
            className="flex items-center gap-0.5 rounded-tag border border-line-soft p-px"
          >
            {FONT_SCALES.map((scale) => {
              const active = Math.abs(st.env.fontScale - scale) < 0.01
              return (
                <Button
                  key={scale}
                  variant="bare"
                  size="inline"
                  data-testid={`mount-env-scale-${scale}`}
                  aria-pressed={active}
                  className={pill(active)}
                  onClick={() => setMountEnv(frameId, { fontScale: scale })}
                >
                  {scale}×
                </Button>
              )
            })}
          </div>
        </>
      )}
      {hasEnv && hasPlayback && <span aria-hidden="true" className="h-3.5 w-px bg-line-soft" />}
      {hasPlayback && (
        <>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-playback-toggle"
            aria-label={st.playback.paused ? 'Play' : 'Pause'}
            aria-pressed={st.playback.paused}
            className={cn(pill(st.playback.paused), 'gap-1')}
            onClick={() => setMountPlayback(frameId, { paused: !st.playback.paused })}
          >
            {st.playback.paused ? (
              <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.8 1.2l5 2.8-5 2.8z" fill="currentColor" />
              </svg>
            ) : (
              <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.5 1.3h1.8v5.4H1.5zm3.2 0h1.8v5.4H4.7z" fill="currentColor" />
              </svg>
            )}
            {st.playback.paused ? 'Play' : 'Pause'}
          </Button>
          <div
            data-testid="mount-playback-speed"
            role="group"
            aria-label="Playback speed"
            className="flex items-center gap-0.5 rounded-tag border border-line-soft p-px"
          >
            {PLAYBACK_RATES.map((rate) => {
              const active = Math.abs(st.playback.rate - rate) < 0.01
              return (
                <Button
                  key={rate}
                  variant="bare"
                  size="inline"
                  data-testid={`mount-playback-rate-${rate}`}
                  aria-pressed={active}
                  className={pill(active)}
                  onClick={() => setMountPlayback(frameId, { rate })}
                >
                  {rate}×
                </Button>
              )
            })}
          </div>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-playback-step"
            className={pill(false)}
            onClick={() => setMountPlayback(frameId, { stepMs: 16 })}
          >
            +16ms
          </Button>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-playback-reset"
            className={pill(false)}
            onClick={() => setMountPlayback(frameId, { reset: true })}
          >
            Reset
          </Button>
        </>
      )}
    </div>
  )
}

function boxStyle(b: MountBounds): CSSProperties {
  return { left: b.x, top: b.y, width: b.width, height: b.height }
}

function MountInlineTextInput({
  frameId,
  edit,
  bounds,
}: {
  frameId: string
  edit: MountInlineEdit
  bounds: MountBounds
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const cancelling = useRef(false)
  useEffect(() => {
    cancelling.current = false
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [edit.nodeId, edit.propKey])

  return (
    <Input
      ref={inputRef}
      variant="bare"
      inputSize="auto"
      type="text"
      data-testid="mount-inline-text-editor"
      data-node-id={edit.nodeId}
      aria-label="Edit text on canvas"
      value={edit.value}
      className="pointer-events-auto absolute z-[6] box-border rounded-tag bg-surface px-1.5 text-ink outline-none"
      style={{
        ...boxStyle(bounds),
        minWidth: 24,
        minHeight: 16,
        fontSize: Math.min(Math.max(12, Math.round(bounds.height * 0.5)), 32),
        boxShadow: `0 0 0 calc(1.5px / var(--zoom, 1)) ${SELECT_BLUE}`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => updateMountInlineTextEdit(frameId, e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commitMountInlineTextEdit(frameId)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancelling.current = true
          cancelMountInlineTextEdit(frameId)
        }
      }}
      onBlur={() => {
        if (!cancelling.current) commitMountInlineTextEdit(frameId)
      }}
    />
  )
}

/** Hover outline, selected box with `W × H` badge, and direct canvas inline text input at exact node bounds. */
export function MountOverlay({ frameId }: { frameId: string }) {
  const st = useStore((s) => s.mountFrames[frameId])
  const layerHover = useStore((s) => (s.hoveredLayer?.frameId === frameId ? s.hoveredLayer.selector : null))
  if (!st) return null
  const selected = st.selectedNode && st.selectedNode.id === st.selectedId ? st.selectedNode : null
  const inlineNode = st.inlineEdit
    ? selected && selected.id === st.inlineEdit.nodeId
      ? selected
      : findMountNode(st.nodes, st.inlineEdit.nodeId)
    : null
  const layerId = layerHover?.startsWith('mount:') ? layerHover.slice(6) : null
  const hoverBounds = layerId
    ? (findMountNode(st.nodes, layerId)?.bounds ?? st.hoverBounds)
    : st.hoverId
      ? st.hoverBounds
      : null
  const hoverShown = hoverBounds && (layerId ?? st.hoverId) !== st.selectedId
  return (
    <>
      {hoverShown && (
        <div
          data-testid="mount-hover-outline"
          className="pointer-events-none absolute z-[4] border border-dashed"
          style={{ ...boxStyle(hoverBounds), borderColor: SELECT_BLUE, borderWidth: 'calc(1px / var(--zoom, 1))' }}
        />
      )}
      {selected && (
        <div
          data-testid="mount-selection-box"
          data-node-id={selected.id}
          className="pointer-events-none absolute z-[3]"
          style={{
            ...boxStyle(selected.bounds),
            boxShadow: `inset 0 0 0 calc(1.5px / var(--zoom, 1)) ${SELECT_BLUE}`,
          }}
        >
          <span
            data-testid="mount-size-badge"
            className="absolute left-1/2 top-full whitespace-nowrap rounded-tag px-1 py-px text-micro font-medium leading-none text-white"
            style={{
              background: SELECT_BLUE,
              transform: 'translate(-50%, calc(4px / var(--zoom, 1))) scale(calc(1 / var(--zoom, 1)))',
              transformOrigin: '50% 0',
            }}
          >
            {Math.round(selected.bounds.width)} × {Math.round(selected.bounds.height)}
          </span>
        </div>
      )}
      {st.inlineEdit && inlineNode && (
        <MountInlineTextInput frameId={frameId} edit={st.inlineEdit} bounds={inlineNode.bounds} />
      )}
    </>
  )
}
