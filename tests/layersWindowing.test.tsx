// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'

vi.mock('../src/lib/api', () => ({
  api: {
    canvasLibrary: () => new Promise(() => {}),
  },
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { useStore } = await import('../src/lib/store')
const { LayersPanel } = await import('../src/components/LayersPanel')
const { TooltipProvider } = await import('../src/components/ui/tooltip')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeFrames(count: number): Frame[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `f${i}`,
    canvasId: 'c1',
    name: `Screen ${String(i).padStart(3, '0')}`,
    x: i * 400,
    y: 0,
    width: 375,
    height: 812,
    html: '<div><p>Hello</p></div>',
    createdAt: i,
    updatedAt: i,
    updatedBy: 'me',
  }))
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('windows flat dense frame lists (>48) and scrolls selected frames into the mounted window', async () => {
  const frames = makeFrames(128)
  useStore.getState().setCanvas({ id: 'c1', name: 'Dense', frames } as Canvas)
  useStore.setState({ selectedId: null, selectedIds: [], selectedElement: null })

  act(() =>
    root.render(
      <TooltipProvider>
        <LayersPanel onAddFrame={() => {}} />
      </TooltipProvider>,
    ),
  )

  // Frames list runs front-to-back ([...frames].reverse()), so f127 is at the top and f5 is off-window at the bottom
  const initialItems = container.querySelectorAll('[role="treeitem"]')
  expect(initialItems.length).toBeGreaterThan(20)
  expect(initialItems.length).toBeLessThan(65)
  expect(container.querySelector('[data-row-key="f127"]')).not.toBeNull()
  expect(container.querySelector('[data-row-key="f5"]')).toBeNull()

  // Selecting an off-window frame scrolls the panel and mounts its row
  const tree = container.querySelector<HTMLElement>('[role="tree"]')!
  Object.defineProperty(tree, 'clientHeight', { configurable: true, value: 840 })
  await act(async () => {
    useStore.getState().select('f5')
    await new Promise((r) => setTimeout(r, 40))
  })
  expect(tree.scrollTop).toBeGreaterThan(2000)
  expect(container.querySelector('[data-row-key="f5"]')).not.toBeNull()
})
