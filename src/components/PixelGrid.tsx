import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import { useStore } from '../lib/store'

/* The pixel grid, as Figma draws it zoomed in: a hairline on every design-px
   boundary. Below PIXEL_GRID_FROM the cells are too small to read as anything
   but a tint, so it fades in from there and is fully on at PIXEL_GRID_FULL. */
const PIXEL_GRID_FROM = 3
const PIXEL_GRID_FULL = 5

export function pixelGridOpacity(zoom: number): number {
  const raw = Math.min(1, Math.max(0, (zoom - PIXEL_GRID_FROM) / (PIXEL_GRID_FULL - PIXEL_GRID_FROM)))
  return Math.round(raw * 4) / 4
}

const activeFramePixelGrids = new Set<HTMLElement>()

function applyGridOpacity(el: HTMLElement, opacity: string) {
  el.style.opacity = opacity
  el.style.visibility = opacity === '0' ? 'hidden' : ''
}

/** Update opacity on every currently mounted frame pixel grid without writing `--pixel-grid` onto `.stage`. */
export function setFramePixelGridOpacity(opacity: string) {
  for (const el of activeFramePixelGrids) applyGridOpacity(el, opacity)
}

/** A hairline on every design-px boundary, `width` px thick in the layer's
 *  own units; the tile size is the caller's. */
export function pixelGridLines(width: number): CSSProperties {
  const line = `rgb(128 128 128 / 0.16) ${width}px, transparent ${width}px`
  return { backgroundImage: `linear-gradient(to right, ${line}), linear-gradient(to bottom, ${line})` }
}

/** A frame's pixel grid: over its document, under everything drawn on the
 *  frame (pins, threads, grips), so the grid never covers the canvas's own UI.
 *  It sits in the world, laid out at CSS zoom `layoutZoom` (Stage), where one
 *  design px is the tile and 1/layoutZoom px is one layout px of line. Each
 *  grid initializes its own opacity from store on mount (so late-mounted
 *  culled frames show immediately) and stays synced on zoom/toggle via Stage. */
export function PixelGrid({ layoutZoom }: { layoutZoom: number }) {
  const ref = useRef<HTMLDivElement>(null)
  // At layoutZoom ~1 (iOS WebKit keeps `world.style.zoom` at 1) a 1px line in a
  // 1px tile would fill the frame solid; Stage's screen-space grid takes over.
  const suppressed = layoutZoom <= 1.01
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const s = useStore.getState()
    applyGridOpacity(el, String(s.viewOptions.pixelGrid ? pixelGridOpacity(s.viewport.zoom) : 0))
    activeFramePixelGrids.add(el)
    return () => {
      activeFramePixelGrids.delete(el)
    }
  }, [suppressed])
  if (suppressed) return null
  return (
    <div
      ref={ref}
      data-pixel-grid="frame"
      className="pointer-events-none absolute inset-0 z-[3] will-change-[opacity]"
      style={{ ...pixelGridLines(1 / layoutZoom), backgroundSize: '1px 1px', opacity: 0, visibility: 'hidden' }}
    />
  )
}
