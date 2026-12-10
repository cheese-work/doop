import { useCallback, useEffect, type CSSProperties } from 'react'
import { useStore } from '../lib/store'
import {
  detectMountUrl,
  emptyMountState,
  findMountNode,
  installMountBridge,
  registerMountWindow,
  sendToMount,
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

/** Select / Interact switch, drawn above the frame's header, never in its surface. */
export function MountModeToggle({ frameId }: { frameId: string }) {
  const interact = useStore((s) => s.mountFrames[frameId]?.interact ?? false)
  const set = (next: boolean) =>
    useStore
      .getState()
      .patchMountFrame(frameId, next ? { interact: true, hoverId: null, hoverBounds: null } : { interact: false })
  return (
    <div
      data-testid="mount-mode-toggle"
      className="pointer-events-auto absolute left-0 flex items-center gap-0.5 rounded-full bg-paper p-0.5 shadow-ring"
      style={{
        bottom: 'calc(100% + 26px / var(--zoom, 1))',
        transform: 'scale(calc(1 / var(--zoom, 1)))',
        transformOrigin: '0 100%',
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <Button
        data-testid="mount-mode-select"
        aria-pressed={!interact}
        variant={interact ? 'bare' : 'brand'}
        size="pill"
        onClick={() => set(false)}
      >
        Select
      </Button>
      <Button
        data-testid="mount-mode-interact"
        aria-pressed={interact}
        variant={interact ? 'brand' : 'bare'}
        size="pill"
        onClick={() => set(true)}
      >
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
