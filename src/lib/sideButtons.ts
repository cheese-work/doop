import { sideButtonStep, type SideButtonStep } from '../../shared/prototype'

const EVENTS = ['mousedown', 'mouseup', 'auxclick'] as const

/**
 * Keeps a mouse's Back and Forward buttons from moving the browser's history
 * while the caller is on screen, as Figma does: on a canvas that history is
 * the pages opened before (in the desktop app, the last tab), nothing the
 * person at the mouse means by Back. The step is refused on every event of
 * the button, since engines differ on which one navigates, and `onStep`, when
 * given, hears it once as the button comes up. Returns the undo.
 *
 * This covers the page's own document; a frame's document hears the buttons
 * over itself and refuses them there (src/frame-runtime/proto.ts).
 */
export function takeSideButtons(onStep?: (direction: SideButtonStep) => void): () => void {
  function onButton(e: MouseEvent) {
    const direction = sideButtonStep(e.button)
    if (!direction) return
    e.preventDefault()
    if (e.type === 'mouseup') onStep?.(direction)
  }
  for (const type of EVENTS) window.addEventListener(type, onButton, true)
  return () => {
    for (const type of EVENTS) window.removeEventListener(type, onButton, true)
  }
}
