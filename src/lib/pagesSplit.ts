/* The split between the Pages list and the Layers tree in the canvas rail.
   A canvas starts with a content-sized Pages section. After a resize its
   height is a share of the rail, clamped to keep both lists usable. */
import { useEffect, useLayoutEffect, useState } from 'react'

/** the least the Pages section gets with no move picker: its heading, one page row,
 *  the list's bottom padding and the 1px divider (30 + 27 + 4 + 1px);
 *  PagesPanel's classes set those sizes */
export const PAGES_BASE_MIN_PX = 62
/** what the move picker adds while it is shown (its 32px trigger and 8px of padding) */
export const PAGES_MOVE_PICKER_PX = 40
/** Room for the rail header, Layers heading, one row and the search footer. */
export const LAYERS_MIN_PX = 144
/** The CSS variable the rail carries for what sits under the Layers tree (the Archive and Trash panel and the
 *  bound-repo footer): the Layers side keeps that much room on top of `LAYERS_MIN_PX`, so the tree is never
 *  squeezed to nothing and the footer never clips under a large split. Set and cleared by `useLayersExtra`. */
export const LAYERS_EXTRA_VAR = '--layers-extra'
/** Fired on the rail when `LAYERS_EXTRA_VAR` changes, so the split's range follows without the Pages section moving. */
export const LAYERS_EXTRA_EVENT = 'layers-extra'
/** how far one arrow press moves the split */
const PAGES_KEY_STEP_PX = 10

const STORAGE_KEY = 'doop:layers-pages-split'

/** the least the Pages section gets: one page row, plus the move picker while it is shown */
export function pagesMinPx(withMovePicker: boolean): number {
  return withMovePicker ? PAGES_BASE_MIN_PX + PAGES_MOVE_PICKER_PX : PAGES_BASE_MIN_PX
}

/** the most the Pages section gets: the room the Layers tree leaves, never below `minPx` */
export function pagesMaxPx(railPx: number, minPx: number, extraPx = 0): number {
  return Math.max(minPx, railPx - LAYERS_MIN_PX - extraPx)
}

/** a Pages height, held between `minPx` and the room the Layers tree keeps */
export function clampPagesPx(px: number, railPx: number, minPx: number, extraPx = 0): number {
  return Math.min(pagesMaxPx(railPx, minPx, extraPx), Math.max(minPx, px))
}

/** a Pages height as a percentage of the rail */
export function pagesPctOf(px: number, railPx: number): number {
  return (px / railPx) * 100
}

/** The same height bounds as `clampPagesPx`, applied during layout. */
export function pagesHeightCss(pct: number, minPx: number): string {
  return `clamp(${minPx}px, ${pct}%, calc(100% - ${LAYERS_MIN_PX}px - var(${LAYERS_EXTRA_VAR}, 0px)))`
}

/** the Pages height an arrow key, Home or End asks for; undefined for any other key.
 *  Home and End clamp infinity, so they stop at the same limits as a drag. */
export function pagesPxAfterKey(
  key: string,
  pagesPx: number,
  railPx: number,
  minPx: number,
  extraPx = 0,
): number | undefined {
  switch (key) {
    case 'ArrowUp':
      return clampPagesPx(pagesPx - PAGES_KEY_STEP_PX, railPx, minPx, extraPx)
    case 'ArrowDown':
      return clampPagesPx(pagesPx + PAGES_KEY_STEP_PX, railPx, minPx, extraPx)
    case 'Home':
      return clampPagesPx(-Infinity, railPx, minPx, extraPx)
    case 'End':
      return clampPagesPx(Infinity, railPx, minPx, extraPx)
    default:
      return undefined
  }
}

/** a stored split, or null when it is missing or not a percentage of the rail */
export function readPagesPct(raw: string | null): number | null {
  if (raw === null) return null
  const pct = Number(raw)
  return Number.isFinite(pct) && pct > 0 && pct < 100 ? pct : null
}

/** The split as last set for this canvas. The caller is keyed by canvas ID. */
export function usePagesPct(canvasId: string): [number | null, (pct: number) => void] {
  const key = `${STORAGE_KEY}:${canvasId}`
  const [pct, setPct] = useState<number | null>(() => readStoredPct(key))
  useEffect(() => {
    try {
      if (pct !== null) localStorage.setItem(key, String(pct))
    } catch {
      /* the split still works when it cannot be saved */
    }
  }, [key, pct])
  return [pct, setPct]
}

function readStoredPct(key: string): number | null {
  try {
    return readPagesPct(localStorage.getItem(key))
  } catch {
    return null
  }
}

/** The room the rail keeps under the Layers tree for `LAYERS_EXTRA_VAR`, in px (0 when nothing sets it). */
export function layersExtraPx(rail: HTMLElement): number {
  return parseFloat(getComputedStyle(rail).getPropertyValue(LAYERS_EXTRA_VAR)) || 0
}

/** Keep the rail's `LAYERS_EXTRA_VAR` at the height of the element the returned ref is on, while it is mounted. */
export function useLayersExtra() {
  const [el, setEl] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const rail = el?.closest<HTMLElement>('[data-slot="panel"]')
    if (!el || !rail) return
    const sync = () => {
      rail.style.setProperty(LAYERS_EXTRA_VAR, `${el.getBoundingClientRect().height}px`)
      rail.dispatchEvent(new Event(LAYERS_EXTRA_EVENT))
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => {
      observer.disconnect()
      rail.style.removeProperty(LAYERS_EXTRA_VAR)
      rail.dispatchEvent(new Event(LAYERS_EXTRA_EVENT))
    }
  }, [el])
  return setEl
}
