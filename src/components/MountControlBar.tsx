import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Frame } from '../../shared/types'
import { api } from '../lib/api'
import { trackPngCopy } from '../lib/exportEvents'
import { copyFramePng } from '../lib/frameExport'
import { recordUpdates, trackSave } from '../lib/history'
import { PUSH_DURATION_MS, pushApart, pushEase } from '../lib/framePush'
import { MOUNT_WIDTH_PRESETS, breakpointFor, presetForWidth, type MountWidthPreset } from '../lib/mountPresets'
import { setMountEnv, setMountPlayback } from '../lib/neutralMountBridge'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import { Button } from './ui/button'

const FONT_SCALES = [1, 1.25, 1.5] as const
const PLAYBACK_RATES = [1, 0.5, 0.25] as const

/** the readout of a font scale: `1.0×`, `1.25×`, `1.5×` */
function scaleLabel(scale: number): string {
  return `${Number.isInteger(scale) ? scale.toFixed(1) : scale}×`
}

/** A hairline between two clusters of the bar. */
function Divider() {
  return <span data-testid="mount-bar-divider" aria-hidden="true" className="h-4 w-px shrink-0 bg-line-soft" />
}

/** A dropdown that hangs under its trigger and closes on an outside press or Escape. */
function BarPopover({
  testId,
  label,
  trigger,
  children,
}: {
  testId: string
  label: string
  trigger: (open: boolean, toggle: () => void) => ReactNode
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div ref={ref} className="relative flex items-center">
      {trigger(open, () => setOpen((v) => !v))}
      {open && (
        <div
          data-testid={testId}
          role="menu"
          aria-label={label}
          className="absolute left-0 top-full z-10 mt-1.5 flex min-w-28 flex-col gap-0.5 rounded-control bg-surface p-1 shadow-pop"
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}

const iconBtn = (active = false) =>
  cn('size-6 rounded-pill p-0', active ? 'bg-paper-deep text-ink' : 'text-ink-soft hover:bg-paper-deep hover:text-ink')

const menuItem = (active: boolean) =>
  cn(
    'h-6 w-full justify-between rounded-tag px-2 py-0 text-label tabular-nums',
    active ? 'bg-paper-deep font-medium text-ink' : 'text-ink-soft hover:text-ink',
  )

/** Resize a mounted frame to a preset width, as an undoable edit like the Inspector's W field. */
/**
 * Lay a mounted frame out at another width. Frames beside it on its row move away to keep the room they had (as like
 * magnetic poles push apart), sliding there on this screen; widening and the moves are one undo step.
 */
function applyMountWidth(frame: Frame, width: number) {
  if (frame.width === width) return
  const store = useStore.getState()
  const others = (store.canvas?.frames ?? [])
    .filter((f) => f.id !== frame.id && (f.pageId ?? null) === (frame.pageId ?? null) && !f.hidden)
    .map((f) => ({
      id: f.id,
      x: f.x,
      y: f.y,
      width: f.width,
      height: f.height,
      fixed: !!f.locked || !!f.rotation,
    }))
  const pushes = pushApart(frame, { ...frame, id: frame.id, width }, others)
  const moved = others.filter((o) => pushes.has(o.id)).map((o) => ({ id: o.id, from: o.x, to: pushes.get(o.id)! }))
  recordUpdates([
    { frameId: frame.id, before: { width: frame.width }, after: { width } },
    ...moved.map((m) => ({ frameId: m.id, before: { x: m.from }, after: { x: m.to } })),
  ])
  store.patchFrameLocal(frame.id, { width })
  const save = Promise.all([
    api.updateFrame(frame.id, { width }),
    ...moved.map((m) => api.updateFrame(m.id, { x: m.to })),
  ])
  trackSave(save)
  save.catch(console.error)
  slideFrames(moved)
}

/** Slide frames to their new x on this screen only (the saves already carry the end), unless motion is reduced. */
function slideFrames(moves: { id: string; from: number; to: number }[]) {
  if (!moves.length) return
  const { patchFrameLocal } = useStore.getState()
  if (typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    for (const m of moves) patchFrameLocal(m.id, { x: m.to })
    return
  }
  const start = performance.now()
  /* the x each frame was last set to here: a frame someone else moves meanwhile is left alone */
  const last = new Map(moves.map((m) => [m.id, m.from]))
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / PUSH_DURATION_MS)
    const frames = useStore.getState().canvas?.frames ?? []
    for (const m of moves) {
      const at = last.get(m.id)
      if (at === undefined) continue
      const f = frames.find((x) => x.id === m.id)
      /* the room's echo of our own save lands on m.to; anything else is someone else's move */
      if (!f || (f.x !== at && f.x !== m.to)) {
        last.delete(m.id)
        continue
      }
      const x = t >= 1 ? m.to : Math.round((m.from + (m.to - m.from) * pushEase(t)) * 100) / 100
      useStore.getState().patchFrameLocal(m.id, { x })
      last.set(m.id, x)
    }
    if (t < 1 && last.size) requestAnimationFrame(step)
  }
  for (const m of moves) patchFrameLocal(m.id, { x: m.from })
  requestAnimationFrame(step)
}

/**
 * The floating glass bar above a selected mount frame, in three clusters split by hairlines:
 *  1. mode: Select | Interact
 *  2. responsive: width preset, live `W×H dp` with its Material 3 class, theme, font scale
 *  3. playback and actions: play/pause, speed popover, Copy PNG, Reset
 * The environment and playback controls appear only when `mount:ready.capabilities` advertises them.
 */
export function MountControlBar({
  frameId,
  comparing,
  onCompare,
}: {
  frameId: string
  comparing?: boolean
  onCompare?: () => void
}) {
  const t = useT()
  const st = useStore((s) => s.mountFrames[frameId])
  const frame = useStore((s) => s.canvas?.frames.find((f) => f.id === frameId) ?? null)
  const readOnly = useStore((s) => !canEditOpenCanvas(s))
  if (!st || !frame) return null
  const hasEnv = st.capabilities.includes('env')
  const hasPlayback = st.capabilities.includes('playback')
  const width = Math.round(frame.width)
  const height = Math.round(frame.height)
  const preset = presetForWidth(width)
  const breakpoint = breakpointFor(width)

  const pill = (active: boolean) =>
    cn(
      'h-5 rounded-pill px-1.5 py-0 text-micro leading-none tabular-nums',
      active ? 'bg-surface font-medium text-ink shadow-ring' : 'text-ink-faint hover:text-ink-soft',
    )

  return (
    <div
      data-testid="mount-control-bar"
      role="toolbar"
      aria-label="Preview toolbar"
      className="pointer-events-auto absolute bottom-full left-0 z-[5] flex origin-bottom-left items-center gap-2 whitespace-nowrap rounded-pill border border-line-soft/70 bg-surface/70 px-2 py-1 shadow-float backdrop-blur-xl backdrop-saturate-150"
      style={{ transform: 'scale(calc(1 / var(--zoom, 1))) translateY(-30px)' }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <BarPopover
        testId="mount-preset-menu"
        label="Width presets"
        trigger={(open, toggle) => (
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-preset-trigger"
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={readOnly || !!frame.locked}
            className={cn(pill(open), 'h-6 gap-1 px-2')}
            onClick={toggle}
          >
            {preset ? `${preset.label} ${preset.width}dp` : 'Custom'}
            <svg width="7" height="7" viewBox="0 0 8 8" aria-hidden="true">
              <path d="M1 2.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </Button>
        )}
      >
        {(close) =>
          MOUNT_WIDTH_PRESETS.map((p: MountWidthPreset) => (
            <Button
              key={p.id}
              variant="bare"
              size="inline"
              role="menuitemradio"
              aria-checked={width === p.width}
              data-testid={`mount-preset-${p.width}`}
              className={menuItem(width === p.width)}
              onClick={() => {
                applyMountWidth(frame, p.width)
                close()
              }}
            >
              <span>{p.label}</span>
              <span className="text-ink-faint">{p.width}dp</span>
            </Button>
          ))
        }
      </BarPopover>
      <span
        data-testid="mount-size-readout"
        className="text-micro tabular-nums text-ink-soft"
        title="Live frame size in dp"
      >
        {width}×{height} dp
      </span>
      <span
        data-testid="mount-breakpoint"
        data-breakpoint={breakpoint}
        title="Material 3 window size class"
        className="rounded-pill bg-brand/10 px-1.5 py-0.5 text-micro font-medium leading-none text-brand"
      >
        {breakpoint}
      </span>
      {hasEnv && (
        <>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-env-theme"
            data-theme={st.env.theme}
            aria-label="Toggle theme"
            title={st.env.theme === 'dark' ? 'Dark' : 'Light'}
            aria-pressed={st.env.theme === 'dark'}
            className={iconBtn(st.env.theme === 'dark')}
            onClick={() => setMountEnv(frameId, { theme: st.env.theme === 'dark' ? 'light' : 'dark' })}
          >
            {st.env.theme === 'dark' ? (
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                <path d="M9.8 7.7A4.5 4.5 0 014.3 2.2a4.5 4.5 0 105.5 5.5z" fill="currentColor" />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                <circle cx="6" cy="6" r="2.5" fill="currentColor" />
                <path
                  d="M6 1v1.4M6 9.6V11M1 6h1.4M9.6 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </Button>
          <div
            data-testid="mount-env-font-scale"
            role="group"
            aria-label="Font scale"
            className="flex items-center rounded-pill bg-paper-deep/70 p-0.5"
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
                  {scaleLabel(scale)}
                </Button>
              )
            })}
          </div>
        </>
      )}
      <Divider />
      {hasPlayback && (
        <>
          <Button
            variant="bare"
            size="inline"
            data-testid="mount-playback-toggle"
            aria-label={st.playback.paused ? 'Play' : 'Pause'}
            title={st.playback.paused ? 'Play' : 'Pause'}
            aria-pressed={st.playback.paused}
            className={iconBtn(st.playback.paused)}
            onClick={() => setMountPlayback(frameId, { paused: !st.playback.paused })}
          >
            {st.playback.paused ? (
              <svg width="9" height="9" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.8 1.2l5 2.8-5 2.8z" fill="currentColor" />
              </svg>
            ) : (
              <svg width="9" height="9" viewBox="0 0 8 8" aria-hidden="true">
                <path d="M1.5 1.3h1.8v5.4H1.5zm3.2 0h1.8v5.4H4.7z" fill="currentColor" />
              </svg>
            )}
          </Button>
          <BarPopover
            testId="mount-playback-speed-menu"
            label="Playback speed"
            trigger={(open, toggle) => (
              <Button
                variant="bare"
                size="inline"
                data-testid="mount-playback-speed"
                aria-haspopup="menu"
                aria-expanded={open}
                className={cn(pill(open), 'h-6 px-2')}
                onClick={toggle}
              >
                {st.playback.rate}×
              </Button>
            )}
          >
            {(close) => (
              <>
                {PLAYBACK_RATES.map((rate) => {
                  const active = Math.abs(st.playback.rate - rate) < 0.01
                  return (
                    <Button
                      key={rate}
                      variant="bare"
                      size="inline"
                      role="menuitemradio"
                      aria-checked={active}
                      data-testid={`mount-playback-rate-${rate}`}
                      className={menuItem(active)}
                      onClick={() => {
                        setMountPlayback(frameId, { rate })
                        close()
                      }}
                    >
                      {rate}×
                    </Button>
                  )
                })}
                <Button
                  variant="bare"
                  size="inline"
                  role="menuitem"
                  data-testid="mount-playback-step"
                  className={menuItem(false)}
                  onClick={() => {
                    setMountPlayback(frameId, { stepMs: 16 })
                    close()
                  }}
                >
                  +16ms
                </Button>
              </>
            )}
          </BarPopover>
        </>
      )}
      <Button
        variant="bare"
        size="inline"
        data-testid="mount-refresh"
        aria-label="Refresh preview"
        title="Refresh preview"
        className={iconBtn()}
        onClick={() => useStore.getState().patchMountFrame(frameId, { reloadNonce: (st.reloadNonce ?? 0) + 1 })}
      >
        <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
          <path
            d="M10 6a4 4 0 11-1.2-2.85M10 1.6v2.2H7.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </Button>
      <Button
        variant="bare"
        size="inline"
        data-testid="mount-copy-png"
        aria-label="Copy PNG"
        title="Copy PNG"
        className={iconBtn()}
        onClick={() => {
          trackPngCopy('frame', 'mount_toolbar')
          void copyFramePng(frame)
        }}
      >
        <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
          <rect x="4" y="4" width="6.5" height="6.5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.1" />
          <path
            d="M8 4V2.7A1.2 1.2 0 006.8 1.5H2.7A1.2 1.2 0 001.5 2.7v4.1A1.2 1.2 0 002.7 8H4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.1"
          />
        </svg>
      </Button>
      {onCompare && (
        <Button
          variant="bare"
          size="inline"
          className={comparing ? 'h-5 rounded-pill bg-brand px-1.5 py-0 text-micro text-white' : pill(false)}
          aria-pressed={comparing}
          onClick={onCompare}
        >
          {t('stage.compare')}
        </Button>
      )}
      {hasPlayback && (
        <Button
          variant="bare"
          size="inline"
          data-testid="mount-playback-reset"
          aria-label="Reset"
          title="Reset"
          className={iconBtn()}
          onClick={() => setMountPlayback(frameId, { reset: true })}
        >
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
            <path
              d="M2.2 6a3.8 3.8 0 103.8-3.8H4.2M4.2 2.2L5.8.7M4.2 2.2l1.6 1.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </Button>
      )}
    </div>
  )
}
