// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Canvas, Frame } from '../shared/types'
import { emptyMountState } from '../src/lib/neutralMountBridge'
import { useCulledFrames } from '../src/components/useCulledFrames'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { useStore } = await import('../src/lib/store')
const { FrameView } = await import('../src/components/FrameView')
const { TooltipProvider } = await import('../src/components/ui/tooltip')
const { wokenMounts } = await import('../src/lib/mountWake')
const { markMountMissing, mountMissing, setMountSnapshot, clearMountSnapshots } =
  await import('../src/lib/mountKeepAlive')
const { installLoadPerformance } = await import('../src/lib/canvasPerformance')
const { MOUNT_LOADING } = await import('../src/lib/mountLoading')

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
  clearMountSnapshots()
  vi.unstubAllGlobals()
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

  it('RC-645: does not boot when the tool changes or the frame is locked during the rest', () => {
    render(false)
    pointer('pointermove', 'a')
    act(() => useStore.setState({ tool: 'hand' }))
    rest()
    expect(wokenMounts().size).toBe(0)
    act(() => useStore.setState({ tool: 'select' }))
    pointer('pointermove', 'a')
    act(() => useStore.getState().upsertFrame({ ...FRAMES[0]!, locked: true, updatedAt: 2 }))
    rest()
    expect(wokenMounts().size).toBe(0)
  })

  it.each([
    ['never says ready, under a cached backdrop', '/api/mounts/apps/x/b/?screen=S', false],
    ['says ready and never sends its tree', 'https://x.test/silent', true],
  ])('RC-645: stops saying the layers are loading when the page %s', async (_, url, ready) => {
    /* a stored picture at the static snapshot URL covers the page, as a cached backdrop does */
    vi.stubGlobal(
      'Image',
      class {
        onload?: () => void
        set src(_url: string) {
          queueMicrotask(() => this.onload?.())
        }
      },
    )
    const frame = { ...mount(ready ? 'silent' : 'covered'), html: mount('a').html.replace('https://x.test/m', url) }
    act(() => useStore.getState().setCanvas({ ...useStore.getState().canvas!, id: frame.id, frames: [frame] }))
    await act(async () =>
      root.render(
        <TooltipProvider>
          <FrameView frame={frame} layoutZoom={1} mounted />
        </TooltipProvider>,
      ),
    )
    if (ready)
      act(() => useStore.setState({ mountFrames: { [frame.id]: { ...emptyMountState(url), ready, revision: -1 } } }))
    const pill = () => surface(frame.id).textContent
    expect(pill()).toContain('Loading layers…')
    act(() => void vi.advanceTimersByTime(MOUNT_LOADING.failMs + 1000))
    expect(pill()).not.toContain('Loading layers…')
    /* a ready page drew fine, so it is not missing and a late tree still counts */
    expect(mountMissing(frame.id)).toBe(ready ? null : 'timeout')
    if (ready) {
      act(() => useStore.setState({ mountFrames: { [frame.id]: { ...emptyMountState(url), ready, revision: 0 } } }))
      expect(mountMissing(frame.id)).toBeNull()
      expect(pill()).not.toContain('Loading layers…')
      expect(surface(frame.id).textContent).not.toContain('Preview did not load')
    }
    vi.unstubAllGlobals()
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

describe('RC-898 review regressions', () => {
  it('updates the page counter as another screen gains its picture without a store update', () => {
    render(false)
    expect(surface('b').querySelector('[data-testid="mount-loading"]')?.textContent).toContain('0/2')
    act(() => setMountSnapshot('a', 'data:image/png;base64,AA=='))
    expect(surface('b').querySelector('[data-testid="mount-loading"]')?.textContent).toContain('1/2')
  })

  it('allows a current static preview to replace an old browser picture', async () => {
    const url = '/api/mounts/apps/rc898/main/?screen=Sample'
    const frame = { ...mount('static'), html: mount('static').html.replace('https://x.test/m', url) }
    useStore.getState().setCanvas({ id: 'static', name: 'c', frames: [frame], createdAt: 1, updatedAt: 1 })
    useStore.getState().setMountFrame(frame.id, { ...emptyMountState(url), buildId: 'new' })
    setMountSnapshot(frame.id, 'old', undefined, undefined, undefined, true)
    Object.defineProperties(container, { clientWidth: { value: 1000 }, clientHeight: { value: 1000 } })
    const probes: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      probes.push(url)
      return url.includes('/snapshots/') ? new Response(new Blob(['png'])) : new Response(null, { status: 404 })
    })
    vi.stubGlobal(
      'Image',
      class {
        decode = async () => {}
      },
    )
    const stage = { current: container }
    function PictureFrame() {
      const culled = useCulledFrames(stage)
      return <FrameView frame={frame} layoutZoom={1} mounted={!culled.has(frame.id)} />
    }
    await act(async () =>
      root.render(
        <TooltipProvider>
          <PictureFrame />
        </TooltipProvider>,
      ),
    )
    expect(probes.some((p) => p.includes('/snapshots/Sample.png?rev=new.0'))).toBe(true)
    expect(surface(frame.id).querySelector('img[data-testid="mount-snapshot"]')?.getAttribute('src')).toContain(
      '/snapshots/Sample.png?rev=new.0',
    )
  })

  it('reports pictureless screens even when every placeholder contains loading text', () => {
    render(false)
    Object.defineProperties(container, { clientWidth: { value: 1000 }, clientHeight: { value: 1000 } })
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    const request = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', request)
    const stop = installLoadPerformance(container)
    try {
      act(() => void vi.advanceTimersByTime(100))
      expect(request).toHaveBeenCalled()
      const sample = JSON.parse((request.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
      expect(sample.rows).toMatchObject({ visible: 2, pictures: 0, grey: 2 })
    } finally {
      stop()
      vi.restoreAllMocks()
    }
  })
})
