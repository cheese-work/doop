// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'

vi.mock('../src/lib/api', () => ({
  api: { canvasLibrary: () => new Promise(() => {}), updateFrame: () => Promise.resolve() },
  errorMessage: (_err: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/frameBridge', () => ({ requestFrame: vi.fn(async () => null) }))

const { useStore } = await import('../src/lib/store')
const { LayersPanel } = await import('../src/components/LayersPanel')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

const frame = (id: string, x: number): Frame => ({
  id,
  canvasId: 'c1',
  name: id,
  x,
  y: 0,
  width: 412,
  height: 800,
  html: '<!doctype html><html><head></head><body><div><p>A</p></div></body></html>',
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'me',
})
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const row = (key: string) => container.querySelector<HTMLElement>(`[data-row-key="${key}"]`)!

describe('CHE-12503 Option A: Layers frame click focuses the frame', () => {
  beforeEach(() => {
    useStore.getState().setCanvas({ id: 'c1', name: 'Canvas', frames: [frame('f1', 0), frame('f2', 600)] } as Canvas)
    useStore.setState({ selectedId: null, selectedIds: [], selectedElement: null, flyTo: null })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() =>
      root.render(
        <TooltipProvider>
          <LayersPanel onAddFrame={() => {}} />
        </TooltipProvider>,
      ),
    )
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('a plain click on a frame row selects it and asks for a focus fly-to', () => {
    act(() => row('f2').click())
    expect(useStore.getState().selectedId).toBe('f2')
    expect(useStore.getState().flyTo).toMatchObject({ frameId: 'f2', focus: true })
  })

  it('a modifier click is a multi-pick: it never moves the camera', () => {
    act(() => {
      row('f1').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
    })
    expect(useStore.getState().flyTo).toBeNull()
  })

  it('requestFocusFrame ignores a frame that is not on the canvas', () => {
    useStore.getState().requestFocusFrame('nope')
    expect(useStore.getState().flyTo).toBeNull()
  })

  it('the ↵ key keeps its plain fly-to (no focus ratio)', () => {
    useStore.getState().requestFlyTo('f1')
    expect(useStore.getState().flyTo).not.toHaveProperty('focus')
  })
})
