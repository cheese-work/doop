// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'

vi.mock('../src/lib/api', () => ({
  api: {
    updateFrame: vi.fn(() => Promise.resolve({})),
  },
  ApiError: class extends Error {},
  errorMessage: (_err: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/frameBridge', () => ({
  inspectElement: () => Promise.resolve({ rect: { x: 0, y: 0, width: 160, height: 60 } }),
  onFrameChange: () => () => {},
}))

const { useStore } = await import('../src/lib/store')
const { PrototypeAnchorPreview } = await import('../src/components/PrototypeAnchorPreview')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeCanvas(): Canvas {
  const home: Frame = {
    id: 'home',
    canvasId: 'c1',
    pageId: 'p1',
    name: 'HOME',
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    html: '<!doctype html><html><body><button id="drop" data-doop-on="click" data-doop-action="overlay:dropmenu" data-doop-overlay-position="anchor" data-doop-overlay-offset="0,64">Menu</button></body></html>',
    createdAt: 0,
    updatedAt: 1,
    updatedBy: 'Test',
  }
  const dropmenu: Frame = {
    id: 'dropmenu',
    canvasId: 'c1',
    pageId: 'p1',
    name: 'DROPMENU',
    x: 500,
    y: 0,
    width: 160,
    height: 120,
    html: '<!doctype html><html><body></body></html>',
    createdAt: 0,
    updatedAt: 1,
    updatedBy: 'Test',
  }
  return {
    id: 'c1',
    name: 'Test',
    pages: [{ id: 'p1', name: 'Flow' }],
    frames: [home, dropmenu],
    createdAt: 0,
    updatedAt: 0,
  }
}

describe('PrototypeAnchorPreview drag', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    useStore.getState().setCanvas(makeCanvas())
    useStore.getState().setViewport({ x: 0, y: 0, zoom: 1 })
    useStore.getState().setPrototypeMode(true)
    useStore.getState().pickElement({ frameId: 'home', selector: '#drop' }, true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('commits a drag whose pointerdown, pointermove, and pointerup fire before React re-renders', async () => {
    await act(async () => {
      root.render(<PrototypeAnchorPreview />)
      await Promise.resolve()
    })

    const preview = container.querySelector<HTMLElement>('[data-proto-anchor-preview="dropmenu"]')!
    expect(preview).not.toBeNull()
    expect(preview.textContent).toContain('0, 64')
    preview.setPointerCapture = vi.fn()

    act(() => {
      preview.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 20, clientY: 84 }),
      )
      preview.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 50, clientY: 94 }))
      preview.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: 50, clientY: 94 }),
      )
    })

    expect(preview.textContent).toContain('30, 74')
  })
})
