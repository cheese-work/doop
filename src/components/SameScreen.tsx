import { useT } from '@/lib/i18n'
import { pageFrames } from '../../shared/pages'
import { sameScreenMatch, type ScreenState } from '../lib/mountScreens'
import { useStore, type State } from '../lib/store'
import { Button } from './ui/button'

/* Option A of the cross-frame focus: a tap that takes one mounted screen to the screen another frame starts on
   offers that frame (a chip over the screen's corner, an outline on the frame) and moves nothing. Focus glides there and
   leaves a Back chip; the camera never moves by itself. */

function matchFor(s: State, frameId: string) {
  if (!s.canvas || s.following) return null
  const frames = s.activePageId ? pageFrames(s.canvas, s.activePageId) : s.canvas.frames
  const states: Record<string, ScreenState> = {}
  for (const f of frames) {
    const m = s.mountFrames[f.id]
    /* the target may be at rest, a picture whose page has gone: the screen it starts on is still known (RC-301) */
    if (m && (m.ready || f.id !== frameId)) states[f.id] = { startScreen: m.startScreen, screen: m.screen }
  }
  return sameScreenMatch(frameId, frames, states)
}

/** `targetId|screen` for the frame this one now matches, '' for none: a string, so the selector stays stable */
const useMatch = (frameId: string) =>
  useStore((s) => {
    const m = matchFor(s, frameId)
    return m ? `${m.frameId}|${m.screen}` : ''
  })

/** Over the top-right corner of a mounted frame whose screen another frame on the page starts on:
 *  "Same as <screen> → Focus". Above the frame, not under it: a fitted frame's bottom edge sits on the stage's. */
export function SameScreenChip({ frameId }: { frameId: string }) {
  const t = useT()
  const match = useMatch(frameId)
  const targetName = useStore((s) => {
    const id = match.split('|')[0]
    return id ? (s.canvas?.frames.find((f) => f.id === id)?.name ?? '') : ''
  })
  if (!match) return null
  const [targetId, screen] = match.split('|') as [string, string]
  return (
    <div
      data-same-screen-chip=""
      className="pointer-events-auto absolute right-0 bottom-full z-[6] flex origin-bottom-right items-center gap-1.5 whitespace-nowrap rounded-pill bg-surface py-1 pr-1 pl-2.5 text-label text-ink-soft shadow-float"
      style={{ transform: 'scale(calc(1 / var(--zoom, 1))) translateY(-4px)' }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span>{t('stage.sameScreen', { screen })}</span>
      <Button
        size="sm"
        data-same-screen-focus=""
        title={t('stage.sameScreenFocusTitle', { name: targetName })}
        onClick={(e) => {
          e.stopPropagation()
          useStore.getState().focusSameScreen(frameId, targetId)
        }}
      >
        {t('stage.sameScreenFocus')} →
      </Button>
    </div>
  )
}

/** The outline on the frame that starts on the screen another frame has reached. */
export function SameScreenOutline({ frameId }: { frameId: string }) {
  const isTarget = useStore((s) => {
    if (!s.canvas) return false
    const frames = s.activePageId ? pageFrames(s.canvas, s.activePageId) : s.canvas.frames
    return frames.some((f) => f.id !== frameId && s.mountFrames[f.id] && matchFor(s, f.id)?.frameId === frameId)
  })
  if (!isTarget) return null
  return (
    <div
      data-same-screen-target={frameId}
      aria-hidden
      className="pointer-events-none absolute inset-0"
      style={{
        boxShadow: '0 0 0 calc(3px / var(--zoom, 1)) var(--brand)',
        outline: 'calc(1px / var(--zoom, 1)) dashed var(--paper)',
        outlineOffset: 'calc(-1px / var(--zoom, 1))',
      }}
    />
  )
}

/** After a Focus: the way back to where the camera was. */
export function ScreenFocusBack() {
  const t = useT()
  const back = useStore((s) => s.screenBack)
  const fromName = useStore((s) => (back ? (s.canvas?.frames.find((f) => f.id === back.fromFrameId)?.name ?? '') : ''))
  if (!back) return null
  return (
    <div className="pointer-events-auto fixed bottom-16 left-1/2 z-[40] flex -translate-x-1/2 items-center gap-1 rounded-pill bg-surface p-1 shadow-float">
      <Button size="sm" data-screen-focus-back="" onClick={() => useStore.getState().screenFocusBack(true)}>
        ← {t('stage.sameScreenBack', { name: fromName })}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t('stage.sameScreenDismiss')}
        onClick={() => useStore.getState().screenFocusBack(false)}
      >
        ×
      </Button>
    </div>
  )
}
