import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type Ref } from 'react'
import { detectMountUrl } from '../../shared/mountApps'
import { screenBranches, variantName } from '../../shared/screenNav'
import type { Frame } from '../../shared/types'
import {
  getMountSnapshotFullUrl,
  getMountSnapshotUrl,
  mountMissing,
  subscribeMountSnapshots,
} from '../lib/mountKeepAlive'
import { prototypePath } from '../lib/prototype'
import { FramePreview } from './FramePreview'
import { Pressable } from './ui/pressable'

export function ScreenNavPicture({ frame, fullSize = false }: { frame: Frame; fullSize?: boolean }) {
  return detectMountUrl(frame.html) ? (
    <MountPicture frameId={frame.id} fullSize={fullSize} />
  ) : (
    <FramePreview frameId={frame.id} />
  )
}

function MountPicture({ frameId, fullSize }: { frameId: string; fullSize: boolean }) {
  const url = useSyncExternalStore(subscribeMountSnapshots, () => getMountSnapshotUrl(frameId))
  const fullUrl = useSyncExternalStore(subscribeMountSnapshots, () =>
    fullSize ? getMountSnapshotFullUrl(frameId) : null,
  )
  const missing = useSyncExternalStore(subscribeMountSnapshots, () => mountMissing(frameId))
  const [failedFullUrl, setFailedFullUrl] = useState<string | null>(null)
  const useFull = fullUrl && fullUrl !== failedFullUrl
  return url ? (
    <img
      alt=""
      loading="lazy"
      src={useFull ? fullUrl : url}
      onError={useFull ? () => setFailedFullUrl(fullUrl) : undefined}
      className="h-full w-full object-contain"
    />
  ) : (
    <span className="grid h-full place-items-center px-2 text-center text-label text-ink-faint">
      {missing ? 'Preview unavailable' : 'Loading preview…'}
    </span>
  )
}

export function ScreenNavFit({
  variants,
  start,
  frames,
  onBranch,
  panelRef,
}: {
  variants: readonly Frame[]
  start: Frame
  frames: readonly Frame[]
  onBranch: (target: Frame, from: Frame) => void
  panelRef: Ref<HTMLDivElement>
}) {
  const [openingIndex] = useState(() => variants.findIndex((frame) => frame.id === start.id))
  const [index, setIndex] = useState(openingIndex)
  const current = variants[index] ?? start
  const reel = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => {
    const el = reel.current
    if (el) el.scrollTop = openingIndex * el.clientHeight
    heading.current?.focus({ preventScroll: true })
  }, [openingIndex])

  function onKeyDown(event: KeyboardEvent) {
    const el = reel.current
    if (!el || !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(event.key)) return
    event.preventDefault()
    const offset = event.key === 'ArrowUp' || event.key === 'PageUp' ? -1 : 1
    const next = Math.max(0, Math.min(index + offset, variants.length - 1))
    el.scrollTo({ top: next * el.clientHeight, behavior: 'instant' })
    setIndex(next)
  }

  return (
    <div
      ref={panelRef}
      data-nav-fit={current.id}
      onKeyDown={onKeyDown}
      className="grid min-h-0 flex-1 gap-3 overflow-auto pb-3 md:grid-cols-[minmax(0,1fr)_minmax(14rem,22rem)] md:overflow-hidden"
    >
      <div
        ref={reel}
        data-nav-reel=""
        aria-label="Screen variants"
        tabIndex={0}
        className="h-[min(52dvh,30rem)] min-h-0 snap-y snap-mandatory overflow-y-auto overscroll-contain rounded-card bg-paper-deep md:h-full"
        onScroll={(event) => {
          const el = event.currentTarget
          setIndex(Math.round(el.scrollTop / el.clientHeight))
        }}
      >
        {variants.map((frame) => (
          <div key={frame.id} className="grid h-full snap-start snap-always place-items-center [container-type:size]">
            <div
              className="overflow-hidden rounded-row"
              style={{
                aspectRatio: frame.width / frame.height,
                width: `min(100%, calc(100cqh * ${frame.width / frame.height}))`,
              }}
            >
              <ScreenNavPicture frame={frame} fullSize />
            </div>
          </div>
        ))}
      </div>
      <div className="min-w-0 space-y-2 md:overflow-auto">
        <h3 ref={heading} tabIndex={-1} className="break-words font-semibold" aria-live="polite">
          {variantName(current)} · {index + 1} / {variants.length}
        </h3>
        <a
          data-nav-prototype=""
          href={`${prototypePath(current.canvasId, current.id)}&flow=1`}
          target="_blank"
          rel="noopener"
          className="inline-flex min-h-11 items-center rounded-pill bg-paper-deep px-3 text-label font-semibold"
        >
          Open prototype
        </a>
        {screenBranches(current, frames).map(({ key, target, name }) => (
          <Pressable
            key={key}
            data-nav-branch={target.id}
            className="min-h-11 rounded-row bg-paper-deep px-3 py-2 text-label"
            onClick={() => onBranch(target, current)}
          >
            {name} · {variantName(target)}
          </Pressable>
        ))}
      </div>
    </div>
  )
}
