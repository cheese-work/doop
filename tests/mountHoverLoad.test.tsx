// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'
import { emptyMountState } from '../src/lib/neutralMountBridge'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { useStore } = await import('../src/lib/store')
const { FrameView } = await import('../src/components/FrameView')
const { TooltipProvider } = await import('../src/components/ui/tooltip')
const { wokenMounts } = await import('../src/lib/mountWake')
const { markMountMissing } = await import('../src/lib/mountKeepAlive')

const mount = (id: string): Frame => ({
  id,
  canvasId: 'c',
  name: id,
  x: 0,
  y: 0,
  width: 320,
  height: 480,
  html: '<!doctype html><html><head><meta name="doop-extension-mount" content="https://x.test/m"></head><body></body></html>',
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Designer',
})
const FRAMES = [mount('a'), mount('b')]

let root: Root
let container: HTMLDivElement
const surface = (id: string) => container.querySelector<HTMLElement>(`[data-mount-surface="${id}"]`)!
const pointer = (type: string, id: string, pointerType = 'mouse') =>
  act(() => {
    surface(id).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, clientX: 10, clientY: 10 }))
  })
const rest = () => act(() => void vi.advanceTimersByTime(250))
const render = (mounted: boolean) =>
  act(() =>
    root.render(
      <TooltipProvider>
        {FRAMES.map((frame) => (
          <FrameView key={frame.id} frame={frame} layoutZoom={1} mounted={mounted} />
        ))}
      </TooltipProvider>,
    ),
  )

beforeEach(() => {
  vi.useFakeTimers()
  useStore.getState().setCanvas({ id: 'c', name: 'c', frames: FRAMES, createdAt: 1, updatedAt: 1 } as Canvas)
  useStore.setState({ tool: 'select' })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe('RC-631 a resting pointer boots the mount under it', () => {
  it('wakes one mount, keeps it after leaving, and swaps it on a rest elsewhere', () => {
    render(false)
    pointer('pointermove', 'a')
    expect([...wokenMounts().keys()]).toEqual([])
    rest()
    expect([...wokenMounts().keys()]).toEqual(['a'])
    pointer('pointerout', 'a')
    rest()
    expect([...wokenMounts().keys()]).toEqual(['a'])
    pointer('pointermove', 'b')
    rest()
    expect([...wokenMounts().keys()]).toEqual(['b'])
    act(() => root.render(null))
    expect([...wokenMounts().keys()]).toEqual([])
  })

  it('does nothing for a touch, a pass, a moving camera or the Hand', () => {
    render(false)
    pointer('pointermove', 'a', 'touch')
    rest()
    pointer('pointermove', 'a')
    pointer('pointerout', 'a')
    rest()
    pointer('pointermove', 'a')
    act(() => useStore.setState({ viewport: { x: 5, y: 0, zoom: 1 } }))
    rest()
    act(() => useStore.setState({ tool: 'hand' }))
    pointer('pointermove', 'a')
    rest()
    expect(wokenMounts().size).toBe(0)
  })

  it('says the layers are loading until they can be selected, and never beside a missing mount', () => {
    render(true)
    const pill = () => surface('a').querySelector('[role="status"]')?.textContent
    expect(pill()).toBe('Loading layers…')
    act(() =>
      useStore.setState({
        mountFrames: { a: { ...emptyMountState('https://x.test/m'), ready: true, revision: 0 } },
      }),
    )
    expect(pill()).toBeUndefined()
    act(() => useStore.setState({ mountFrames: {} }))
    act(() => markMountMissing('a', 'unpublished'))
    expect(pill()).toBeUndefined()
  })
})
