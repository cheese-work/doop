// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, Frame } from '../shared/types'

const api = { updateFrame: vi.fn(async (_id: string, _patch: object) => ({})) }
vi.mock('../src/lib/api', () => ({ api }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
const copyFramePng = vi.fn(async (_frame: Frame) => {})
vi.mock('../src/lib/frameExport', () => ({ copyFramePng }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { MountControlBar } = await import('../src/components/MountControlBar')
const { emptyMountState } = await import('../src/lib/neutralMountBridge')
const { useStore } = await import('../src/lib/store')
const history = await import('../src/lib/history')

const frame = (width: number): Frame =>
  ({ id: 'f1', canvasId: 'c1', name: 'Mounted', html: '', x: 0, y: 0, width, height: 800 }) as Frame

describe('CHE-12503 floating glass toolbar: responsive presets and live size badge', () => {
  let root: Root
  let container: HTMLDivElement
  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  function click(el: Element | null) {
    expect(el).not.toBeNull()
    act(() => {
      ;(el as HTMLElement).click()
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    history.clearHistory()
    useStore.getState().setCanvas({ id: 'c1', name: 'c', frames: [frame(500)] } as unknown as Canvas)
    useStore.setState({ mountFrames: { f1: { ...emptyMountState('https://x.test'), ready: true } } })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('groups the controls in three clusters split by hairline dividers', async () => {
    useStore.getState().patchMountFrame('f1', { capabilities: ['env', 'playback'] })
    await act(async () => root.render(<MountControlBar frameId="f1" />))
    const bar = q('mount-control-bar')!
    expect(bar.getAttribute('role')).toBe('toolbar')
    expect(bar.className).toContain('backdrop-blur')
    expect(container.querySelectorAll('[data-testid="mount-bar-divider"]')).toHaveLength(2)
    const order = Array.from(bar.querySelectorAll('[data-testid]')).map((el) => el.getAttribute('data-testid'))
    const at = (id: string) => order.indexOf(id)
    expect(at('mount-mode-toggle')).toBeLessThan(at('mount-preset-trigger'))
    expect(at('mount-preset-trigger')).toBeLessThan(at('mount-env-font-scale'))
    expect(at('mount-env-font-scale')).toBeLessThan(at('mount-playback-toggle'))
    expect(at('mount-playback-toggle')).toBeLessThan(at('mount-copy-png'))
    expect(at('mount-copy-png')).toBeLessThan(at('mount-playback-reset'))
  })

  it('shows the live W×H dp and the Material 3 class of the frame', async () => {
    await act(async () => root.render(<MountControlBar frameId="f1" />))
    expect(q('mount-size-readout')!.textContent).toBe('500×800 dp')
    expect(q('mount-breakpoint')!.textContent).toBe('Compact')
    /* a drag of the frame edge writes the store each move: the badge follows without a remount */
    await act(async () => useStore.getState().patchFrameLocal('f1', { width: 700, height: 640 }))
    expect(q('mount-size-readout')!.textContent).toBe('700×640 dp')
    expect(q('mount-breakpoint')!.textContent).toBe('Medium')
    await act(async () => useStore.getState().patchFrameLocal('f1', { width: 900 }))
    expect(q('mount-breakpoint')!.textContent).toBe('Expanded')
  })

  it.each([
    [360, 'Compact'],
    [412, 'Compact'],
    [680, 'Medium'],
    [960, 'Expanded'],
  ])('the %i preset resizes the frame, saves it and updates the badge to %s', async (width, klass) => {
    await act(async () => root.render(<MountControlBar frameId="f1" />))
    expect(q(`mount-preset-${width}`)).toBeNull()
    click(q('mount-preset-trigger'))
    click(q(`mount-preset-${width}`))
    expect(useStore.getState().canvas!.frames[0]!.width).toBe(width)
    expect(api.updateFrame).toHaveBeenCalledWith('f1', { width })
    expect(q('mount-breakpoint')!.textContent).toBe(klass)
    expect(q('mount-preset-trigger')!.textContent).toContain(`${width}dp`)
    /* the menu closes on a pick */
    expect(q(`mount-preset-${width}`)).toBeNull()
  })

  it('names the preset a width matches and says Custom otherwise', async () => {
    useStore.getState().patchFrameLocal('f1', { width: 412 })
    await act(async () => root.render(<MountControlBar frameId="f1" />))
    expect(q('mount-preset-trigger')!.textContent).toContain('Phone 412dp')
    await act(async () => useStore.getState().patchFrameLocal('f1', { width: 500 }))
    expect(q('mount-preset-trigger')!.textContent).toContain('Custom')
  })

  it('closes the preset menu on Escape and keeps selection controls out of read-only canvases', async () => {
    await act(async () => root.render(<MountControlBar frameId="f1" />))
    click(q('mount-preset-trigger'))
    expect(q('mount-preset-menu')).not.toBeNull()
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(q('mount-preset-menu')).toBeNull()
    await act(async () =>
      useStore.getState().setCanvas({ id: 'c1', name: 'c', role: 'view', frames: [frame(500)] } as unknown as Canvas),
    )
    expect((q('mount-preset-trigger') as HTMLButtonElement).disabled).toBe(true)
  })

  it('Copy PNG copies the frame', async () => {
    await act(async () => root.render(<MountControlBar frameId="f1" />))
    click(q('mount-copy-png'))
    expect(copyFramePng).toHaveBeenCalledTimes(1)
    expect(copyFramePng.mock.calls[0]![0].id).toBe('f1')
  })
})
