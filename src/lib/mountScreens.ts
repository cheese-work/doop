/**
 * Which other frame shows the screen a mounted frame has reached. A mount reports the screen it starts on
 * (`mount:ready`'s `preview`) and every screen it moves to after (`mount:screen`). When someone taps through one
 * frame to a screen another frame on the page starts on, the canvas offers to focus that frame: it never moves the
 * camera by itself.
 */

export interface ScreenFrame {
  id: string
  x: number
  y: number
  width: number
  height: number
  hidden?: boolean
}

export interface ScreenState {
  /** the screen the frame starts on, from `mount:ready`; null until it is ready */
  startScreen: string | null
  /** the screen it shows now */
  screen: string | null
}

export interface SameScreenMatch {
  frameId: string
  screen: string
}

const centre = (f: ScreenFrame) => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 })

/** The frame on the page whose own screen `fromId` now shows, nearest first; null while it shows its own. */
export function sameScreenMatch(
  fromId: string,
  frames: readonly ScreenFrame[],
  states: Readonly<Record<string, ScreenState | undefined>>,
): SameScreenMatch | null {
  const from = frames.find((f) => f.id === fromId)
  const st = states[fromId]
  if (!from || !st?.screen || !st.startScreen || st.screen === st.startScreen) return null
  const at = centre(from)
  let best: { id: string; d: number } | null = null
  for (const f of frames) {
    if (f.id === fromId || f.hidden || states[f.id]?.startScreen !== st.screen) continue
    const c = centre(f)
    const d = Math.hypot(c.x - at.x, c.y - at.y)
    if (!best || d < best.d) best = { id: f.id, d }
  }
  return best ? { frameId: best.id, screen: st.screen } : null
}
