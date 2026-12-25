// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'
import { mountMarkerHtml } from '../shared/mountApps'

/* RC-476: a mounted screen paints its live app over everything stacked below it, so a shape dragged onto one on the
   canvas has to come in front, or it vanishes on release. */
const updateFrame = vi.fn((id: string, patch: Partial<Frame>) =>
  Promise.resolve({ ...useStore.getState().canvas!.frames.find((f) => f.id === id)!, ...patch }),
)
vi.mock('../src/lib/api', () => ({
  api: { createFrame: vi.fn(), updateFrame: (...args: Parameters<typeof updateFrame>) => updateFrame(...args) },
  ApiError: class extends Error {},
  errorMessage: (_err: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { clearHistory, undo } = await import('../src/lib/history')
const { drawingDocument } = await import('../src/lib/drawing')
const { FrameView } = await import('../src/components/FrameView')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

const base = { canvasId: 'c1', pageId: 'first', updatedAt: 1, updatedBy: 'Tester' }
const circle = (id: string, y: number, createdAt: number): Frame => ({
  ...base,
  id,
  name: id,
  x: 0,
  y,
  width: 80,
  height: 80,
  createdAt,
  html: drawingDocument({ tool: 'circle', x: 0, y: 0, width: 80, height: 80 }),
})
const screen = (html: string): Frame => ({
  ...base,
  id: 'screen',
  name: 'Screen',
  x: 1000,
  y: 0,
  width: 400,
  height: 600,
  createdAt: 10,
  html,
})
const mounted = screen(mountMarkerHtml('/api/mounts/apps/demo/index.html'))

let container: HTMLDivElement
let root: Root
const stacked = () => useStore.getState().canvas!.frames.map((f) => f.id)

function open(frames: Frame[], selected: string[]) {
  useStore.getState().setCanvas({
    id: 'c1',
    name: 'Mount drop',
    createdAt: 1,
    updatedAt: 1,
    frames,
    pages: [{ id: 'first', name: 'Main' }],
  } as Canvas)
  useStore.getState().setActivePage('first')
  useStore.getState().setTool('select')
  useStore.getState().selectMany(selected)
  act(() =>
    root.render(
      <TooltipProvider>
        <FrameView frame={frames.find((f) => f.id === selected[0])!} layoutZoom={1} />
      </TooltipProvider>,
    ),
  )
}

const pointer = (type: string, init: PointerEventInit) =>
  new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, ...init })

async function drag(dx: number, dy: number) {
  const surface = container.querySelector<HTMLElement>('[data-frame-surface]')!
  act(() => {
    surface.dispatchEvent(pointer('pointerdown', { clientX: 10, clientY: 10 }))
  })
  act(() => {
    window.dispatchEvent(pointer('pointermove', { clientX: 10 + dx, clientY: 10 + dy }))
  })
  await act(async () => {
    window.dispatchEvent(pointer('pointerup', { clientX: 10 + dx, clientY: 10 + dy }))
  })
}

beforeEach(() => {
  updateFrame.mockClear()
  clearHistory()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('keeps one shape in front of the mounted screen it is dragged onto, as one undo step', async () => {
  open([circle('a', 100, 1), mounted], ['a'])
  await drag(1100, 0)
  expect(stacked()).toEqual(['screen', 'a'])
  expect(updateFrame).toHaveBeenCalledTimes(1)
  expect(updateFrame.mock.calls[0]![1]).toMatchObject({ z: 11 })
  await act(async () => {
    await undo()
  })
  expect(stacked()).toEqual(['a', 'screen'])
  expect(useStore.getState().canvas!.frames[0]).toMatchObject({ x: 0, y: 100 })
})

it('keeps two picked shapes in front of the mounted screen, in their own order', async () => {
  open([circle('a', 100, 1), circle('b', 300, 2), mounted], ['a', 'b'])
  await drag(1100, 0)
  expect(stacked()).toEqual(['screen', 'a', 'b'])
  await act(async () => {
    await undo()
  })
  expect(stacked()).toEqual(['a', 'b', 'screen'])
})

it('leaves the stack alone when the picked shapes land on a normal frame', async () => {
  open([circle('a', 100, 1), circle('b', 300, 2), screen('<h1>Plain</h1>')], ['a', 'b'])
  await drag(1100, 0)
  expect(stacked()).toEqual(['a', 'b', 'screen'])
  expect(updateFrame.mock.calls.every(([, patch]) => !('z' in patch))).toBe(true)
})

it('leaves the stack alone for a plain canvas move beside the mounted screen', async () => {
  open([circle('a', 100, 1), mounted], ['a'])
  await drag(200, 0)
  expect(stacked()).toEqual(['a', 'screen'])
  expect(updateFrame.mock.calls[0]![1]).not.toHaveProperty('z')
})
