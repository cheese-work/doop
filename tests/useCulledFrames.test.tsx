// @vitest-environment happy-dom
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCulledFrames } from '../src/components/useCulledFrames'
import { useStore } from '../src/lib/store'
import type { Canvas, Frame } from '../shared/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeFrame(id: string, x: number, y = 0): Frame {
  return {
    id,
    canvasId: 'c1',
    name: id,
    x,
    y,
    width: 390,
    height: 844,
    html: '<div>hi</div>',
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'test',
  }
}

function makeCanvas(id: string, frames: Frame[]): Canvas {
  return {
    id,
    name: id,
    role: 'edit',
    frames,
    pages: [{ id: 'p1', name: 'Page 1' }],
    createdAt: 0,
    updatedAt: 0,
  }
}

let container: HTMLDivElement
let stageEl: HTMLDivElement
let root: Root
let observed: ReadonlySet<string> | null = null

function Harness() {
  const stageRef = useRef<HTMLDivElement>(stageEl)
  stageRef.current = stageEl
  const culled = useCulledFrames(stageRef)
  observed = culled
  return null
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  container = document.createElement('div')
  stageEl = document.createElement('div')
  Object.defineProperty(stageEl, 'clientWidth', { configurable: true, value: 1920 })
  Object.defineProperty(stageEl, 'clientHeight', { configurable: true, value: 1080 })
  document.body.append(container, stageEl)
  root = createRoot(container)
  observed = null
  useStore.setState({
    canvas: makeCanvas('c1', [makeFrame('f1', 0), makeFrame('f2', 500), makeFrame('far', 50_000)]),
    activePageId: 'p1',
    viewport: { x: 0, y: 0, zoom: 1 },
    selectedIds: [],
    selectedId: null,
    flyTo: null,
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  stageEl.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('defers flyTo-selected and viewport-entered frames on dense canvases (>8) while updating small canvases immediately', async () => {
  const denseFrames = [
    ...Array.from({ length: 10 }, (_, i) => makeFrame(`f${i}`, i * 50)),
    makeFrame('near-later', 4000),
    makeFrame('far', 50_000),
  ]
  useStore.setState({ canvas: makeCanvas('c1', denseFrames) })
  act(() => root.render(<Harness />))
  expect(observed).not.toBeNull()
  expect(observed!.has('f0')).toBe(false)
  expect(observed!.has('near-later')).toBe(true)
  expect(observed!.has('far')).toBe(true)

  // Panning on a dense canvas defers newly in-view frames until camera motion settles
  act(() => {
    useStore.getState().setViewport({ x: -3500, y: 0, zoom: 1 })
  })
  expect(observed!.has('near-later')).toBe(true)

  // Step to an off-screen frame via flyTo + select in the same action: stay culled during flight
  act(() => {
    useStore.getState().select('far')
    useStore.getState().requestFlyTo('far')
  })
  await act(async () => {
    await Promise.resolve()
  })
  expect(observed!.has('far')).toBe(true)

  // Advance past FLY_SETTLE_MS (1200 ms) and drip rAF: selected frame mounts
  await act(async () => {
    vi.advanceTimersByTime(1300)
  })
  expect(observed!.has('far')).toBe(false)

  // Switch canvas (small <= 8): all frames stay culled across pre-fit canvas updates until initial fit, then pan updates immediately
  act(() => {
    useStore.setState({
      canvas: makeCanvas('c2', [makeFrame('n1', 0), makeFrame('n2', 4000), makeFrame('n3', 50_000)]),
    })
  })
  expect(observed!.has('n1')).toBe(true)
  expect(observed!.has('n2')).toBe(true)

  act(() => {
    useStore.getState().patchFrameLocal('n1', { name: 'n1-updated' })
  })
  expect(observed!.has('n1')).toBe(true)
  expect(observed!.has('n2')).toBe(true)

  act(() => {
    useStore.getState().setViewport({ x: 10, y: 0, zoom: 1 })
  })
  expect(observed!.has('n1')).toBe(false)
  expect(observed!.has('n2')).toBe(true)

  act(() => {
    useStore.getState().setViewport({ x: -3500, y: 0, zoom: 1 })
  })
  expect(observed!.has('n2')).toBe(false)
  expect(observed!.has('n3')).toBe(true)
})
