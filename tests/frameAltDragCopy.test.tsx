// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'

/* CHE-7083: an ⌥⇧ drag leaves a copy at the origin, and the copy names the page it came from, so the page it lands
   on inherits that page's authors. */
const createFrame = vi.fn((canvasId: string, input: Partial<Frame>, _copiedFrom?: unknown) =>
  Promise.resolve({ ...input, id: 'copy-1', canvasId } as Frame),
)
vi.mock('../src/lib/api', () => ({
  api: {
    createFrame: (...args: Parameters<typeof createFrame>) => createFrame(...args),
    updateFrame: vi.fn(() => Promise.resolve({})),
    deleteFrame: vi.fn(),
  },
  ApiError: class extends Error {},
  errorMessage: (_err: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { FrameView } = await import('../src/components/FrameView')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

const frame: Frame = {
  id: 'f1',
  canvasId: 'c1',
  pageId: 'first',
  name: 'Card',
  x: 0,
  y: 0,
  width: 300,
  height: 200,
  html: '<html><body><h1>Card</h1></body></html>',
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Tester',
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  createFrame.mockClear()
  useStore.getState().setCanvas({
    id: 'c1',
    name: 'Alt drag',
    createdAt: 1,
    updatedAt: 1,
    frames: [frame],
    pages: [{ id: 'first', name: 'Main' }],
  } as Canvas)
  useStore.getState().setActivePage('first')
  useStore.getState().setTool('select')
  useStore.getState().select(null)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const pointer = (type: string, init: PointerEventInit) =>
  new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, ...init })

it('an ⌥ drag of a frame creates its copy, on release, with the source page as the origin', async () => {
  act(() =>
    root.render(
      <TooltipProvider>
        <FrameView frame={frame} layoutZoom={1} />
      </TooltipProvider>,
    ),
  )
  const title = container.querySelector<HTMLElement>('[data-frame-title]')!
  expect(title).not.toBeNull()
  act(() => {
    title.dispatchEvent(pointer('pointerdown', { altKey: true, clientX: 10, clientY: 10 }))
  })
  act(() => {
    window.dispatchEvent(pointer('pointermove', { altKey: true, clientX: 60, clientY: 40 }))
  })
  /* upstream v0.17.0: the copy is made when the drag is let go, with ⌥ still held */
  expect(createFrame).not.toHaveBeenCalled()
  await act(async () => {
    window.dispatchEvent(pointer('pointerup', { altKey: true, clientX: 60, clientY: 40 }))
  })
  expect(createFrame).toHaveBeenCalledTimes(1)
  expect(createFrame.mock.calls[0]![2]).toEqual([{ canvasId: 'c1', pageId: 'first' }])
})
