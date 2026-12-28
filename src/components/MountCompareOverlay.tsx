import { useEffect, useRef, useState } from 'react'
import type { MountComparison, MountShotSide } from '../../shared/types'
import { api, errorMessage } from '../lib/api'
import { timeAgo } from '../lib/time'
import { Input } from './ui/input'
import { useT } from '@/lib/i18n'

export function MountCompareOverlay({ frameId, onClose }: { frameId: string; onClose: () => void }) {
  const [state, setState] = useState<MountComparison>()
  const [error, setError] = useState<string>()
  const [split, setSplit] = useState(50)
  const overlay = useRef<HTMLDivElement>(null)
  const t = useT()

  useEffect(() => {
    overlay.current?.focus({ preventScroll: true })
    let alive = true
    void api.mountComparison(frameId).then(
      (next) => alive && setState(next),
      (err) => alive && setError(errorMessage(err, t('panels.compareFailed'))),
    )
    return () => {
      alive = false
    }
  }, [frameId, t])

  const { before, after, reason, change } = state ?? {}
  const side = (label: string, shot: MountShotSide, clipPath?: string) => (
    <img
      className="absolute inset-0 size-full bg-surface object-none object-left-top"
      src={`data:image/png;base64,${shot.png}`}
      alt={label}
      style={{ clipPath }}
    />
  )
  const label = (name: string, shot: MountShotSide, corner: string) => (
    <span
      className={`absolute top-full mt-2 max-w-[calc(50%-0.25rem)] truncate rounded-tag bg-surface/95 px-2 py-1 text-caption text-ink shadow-ring ${corner}`}
      title={shot.buildId}
    >
      {name} · {timeAgo(shot.takenAt)} · {shot.buildId.slice(0, 8)}
    </span>
  )
  return (
    <div
      ref={overlay}
      tabIndex={-1}
      data-testid="mount-compare-overlay"
      className="pointer-events-none absolute inset-0 z-[4] outline-none"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        onClose()
      }}
    >
      {before && after ? (
        <>
          <div className="absolute inset-0 overflow-hidden">
            {side(t('panels.compareAfter'), after)}
            {side(t('panels.compareBefore'), before, `inset(0 ${100 - split}% 0 0)`)}
            <Input
              type="range"
              role="slider"
              inputSize="auto"
              variant="bare"
              autoFocus
              value={split}
              min={0}
              max={100}
              aria-label={t('stage.beforeAfter')}
              aria-valuenow={split}
              className="peer pointer-events-auto absolute inset-0 size-full cursor-ew-resize touch-none appearance-none opacity-0 [&::-webkit-slider-thumb]:w-0 [&::-moz-range-thumb]:w-0"
              onPointerDown={(event) => event.stopPropagation()}
              onPointerMove={(event) => event.stopPropagation()}
              onChange={(event) => setSplit(event.target.valueAsNumber)}
            />
            <span
              aria-hidden
              className="absolute inset-y-0 -translate-x-1/2 bg-white shadow-pop peer-focus-visible:bg-brand"
              style={{ left: `${split}%`, width: 'calc(2px / var(--zoom, 1))' }}
            >
              <span className="absolute left-1/2 top-1/2 -translate-1/2 rounded-pill bg-surface px-2 py-1 text-caption text-ink shadow-pop">
                ↔
              </span>
            </span>
          </div>
          {label(t('panels.compareBefore'), before, 'left-0')}
          {label(t('panels.compareAfter'), after, 'right-0')}
        </>
      ) : (
        <p
          role="status"
          className="absolute inset-x-2 bottom-2 truncate rounded-control bg-surface px-2 py-1 text-caption text-ink shadow-pop"
          title={error ?? reason ?? change}
        >
          {error ?? reason ?? change ?? (state ? t('panels.compareNoPicture') : t('common.loading'))}
        </p>
      )}
    </div>
  )
}
