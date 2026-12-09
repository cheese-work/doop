// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { FrameView } = await import('../src/components/FrameView')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

/* A live renderer frame another viewer sees: it carries its preview id, but
   the renderer state lives only in the connected browser, so this viewer has
   no cooperFrame for it. It must show a placeholder, not a blank frame. */
const liveFrame: Frame = {
  id: 'f-live',
  canvasId: 'c-live',
  name: 'Live Compose Preview',
  x: 0,
  y: 0,
  width: 300,
  height: 400,
  html: '',
  externalPreviewId: 'com.example.TemplateHomePreview',
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Tester',
}

describe('external renderer placeholder for viewers without a connection', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    const canvas: Canvas = {
      id: 'c-live',
      name: 'Live',
      frames: [liveFrame],
      pages: [{ id: 'p1', name: 'Page 1' }],
    } as unknown as Canvas
    useStore.getState().setCanvas(canvas)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('shows a renderer-not-connected placeholder instead of a blank frame', () => {
    act(() =>
      root.render(
        <TooltipProvider>
          <FrameView frame={liveFrame} layoutZoom={1} />
        </TooltipProvider>,
      ),
    )
    const placeholder = container.querySelector('[data-testid="external-renderer-placeholder"]')
    expect(placeholder).not.toBeNull()
    expect(placeholder?.textContent).toContain('External renderer not connected')
    expect(container.querySelector('[data-testid="cooper-compose-surface"]')).toBeNull()
  })
})
