import { useEffect, useMemo, useRef, useState } from 'react'
import { MAX_PREVIEW_SIDE, PREVIEW_SIZE_MESSAGE } from '../../shared/components'
import { useStore } from '../lib/store'
import { AssetPreviewFrame } from './AssetPreviewFrame'

/** A short fingerprint of a string, to key a refetch on content rather than identity. */
function stamp(text: string): string {
  let hash = 0
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0
  return (hash >>> 0).toString(36)
}

/** The open canvas's token values as a key part: a sheet carries them, so a
 *  token edit redraws a preview the way a new revision does. */
export function useTokenStamp(): string {
  const tokens = useStore((s) => s.canvas?.tokens)
  const themes = useStore((s) => s.canvas?.tokenThemes)
  return useMemo(() => stamp(JSON.stringify([tokens ?? [], themes ?? []])), [tokens, themes])
}

export interface PreviewSheet {
  html: string
  width: number
  height: number
}

/** The size a preview sheet reported it laid out at, or null for any other message.
 *  A script in the component could post one too, so a size is bounded as the
 *  agents' render is. */
function reportedSize(data: unknown): { width: number; height: number } | null {
  if (typeof data !== 'object' || data === null) return null
  const { type, width, height } = data as Record<string, unknown>
  if (type !== PREVIEW_SIZE_MESSAGE || typeof width !== 'number' || typeof height !== 'number') return null
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null
  return { width: Math.min(width, MAX_PREVIEW_SIDE), height: Math.min(height, MAX_PREVIEW_SIDE) }
}

/** A component's sheet in an isolated iframe (its own origin, as frames on the
 *  canvas are; no clicks), fitted into a well of a fixed `height` and centred, so a
 *  list of them never moves while the sheets load (the well is there, empty, from
 *  the first frame). A sheet's cells grow to the component they hold, so its own
 *  size is a floor: the sheet shows at that floor at once, and refits each time it
 *  reports the size it laid out at, which it does again as images and fonts arrive,
 *  so the whole component shows and never a scrollbar. `sheetKey` names what is
 *  drawn, so a new revision asks again, in an iframe of its own. */
export function ComponentThumb({
  title,
  sheetKey,
  load,
  height = 96,
}: {
  title: string
  sheetKey: string
  load: () => Promise<PreviewSheet>
  /** the well's height in px; the sheet is scaled down to fit inside it */
  height?: number
}) {
  const [sheet, setSheet] = useState<({ key: string } & PreviewSheet) | null>(null)
  /* the size the sheet reported, keyed like the sheet that reported it */
  const [laidOut, setLaidOut] = useState<{ key: string; width: number; height: number } | null>(null)
  /* the panel is resizable, so the sheet scales to the card it is in */
  const box = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  const [boxWidth, setBoxWidth] = useState(0)
  const loader = useRef(load)
  useEffect(() => {
    loader.current = load
  })
  useEffect(() => {
    if (!box.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setBoxWidth(entry.contentRect.width)
    })
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    let live = true
    loader
      .current()
      .then((next) => {
        if (live) setSheet({ key: sheetKey, ...next })
      })
      .catch(console.error)
    return () => {
      live = false
    }
  }, [sheetKey])
  /* only the iframe showing now is heard: each sheet has an iframe of its own, so a
     report from one this thumb replaced comes from another window */
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const shown = frame.current
      const size = reportedSize(event.data)
      const key = shown?.dataset.sheetKey
      if (!size || !key || event.source !== shown.contentWindow) return
      setLaidOut({ key, ...size })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])
  const loaded = sheet?.key === sheetKey ? sheet : null
  const measured = loaded && laidOut?.key === loaded.key ? laidOut : null
  const ready = !!loaded && !!measured && boxWidth > 0
  const sheetWidth = Math.max(loaded?.width ?? 0, measured?.width ?? 0)
  const sheetHeight = Math.max(loaded?.height ?? 0, measured?.height ?? 0)
  /* contain: the whole sheet shows, never wider than the well nor taller */
  const scale = loaded && boxWidth > 0 ? Math.min(boxWidth / sheetWidth, height / sheetHeight) : 1
  return (
    <div
      ref={box}
      className="relative w-full overflow-hidden rounded-row bg-paper-deep shadow-ring"
      style={{ height }}
      data-component-thumb={ready ? 'ready' : 'loading'}
    >
      {loaded && boxWidth > 0 && (
        <AssetPreviewFrame
          key={loaded.key}
          ref={frame}
          data-sheet-key={loaded.key}
          title={title}
          scripts
          srcDoc={loaded.html}
          tabIndex={-1}
          className="pointer-events-none absolute top-1/2 left-1/2 origin-center border-0 bg-surface"
          style={{
            width: sheetWidth,
            height: sheetHeight,
            transform: `translate(-50%, -50%) scale(${scale})`,
          }}
        />
      )}
    </div>
  )
}
