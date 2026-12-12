import { useCallback, useEffect, type CSSProperties } from 'react'
import { useStore } from '../lib/store'
import {
  detectMountUrl,
  emptyMountState,
  findMountNode,
  installMountBridge,
  registerMountWindow,
  sendToMount,
  type MountBadge,
  type MountBounds,
} from '../lib/neutralMountBridge'
import { FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY, counterZoom } from '../lib/layoutZoom'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'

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
      .patchMountFrame(frameId, next ? { interact: true, hoverId: null, hoverBounds: null } : { interact: false })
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

function boxStyle(b: MountBounds): CSSProperties {
  return { left: b.x, top: b.y, width: b.width, height: b.height }
}

/** Hover outline and selected box with its `W × H` badge, at the node's exact bounds, in the frame's design pixels. */
export function MountOverlay({ frameId }: { frameId: string }) {
  const st = useStore((s) => s.mountFrames[frameId])
  const layerHover = useStore((s) => (s.hoveredLayer?.frameId === frameId ? s.hoveredLayer.selector : null))
  if (!st) return null
  const selected = st.selectedNode && st.selectedNode.id === st.selectedId ? st.selectedNode : null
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
    </>
  )
}
