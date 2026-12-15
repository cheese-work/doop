// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { applyMountMessage, emptyMountState } from '../src/lib/neutralMountBridge'

vi.mock('../src/lib/api', () => ({ api: { updateFrame: vi.fn(async () => ({})) } }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { useStaticZoomTile, getMountBackdropUrl, staticTileUrlFor, NeutralMountFrame } =
  await import('../src/components/NeutralMountFrame')
const { mountRevOf } = await import('../src/lib/mountKeepAlive')
const { useStore } = await import('../src/lib/store')

const URL_ = '/api/mounts/apps/demo/main/index.html?screen=Home'
const requested: string[] = []
/** While set, an image does not "load" until `releaseImages()` runs, so a test can look between request and arrival. */
let holdImages = false
const pendingImages: Array<() => void> = []
const releaseImages = () => pendingImages.splice(0).forEach((load) => load())

/** An image that "loads" at once, and remembers what the page asked the server for. */
class FakeImage {
  naturalWidth = 1600
  naturalHeight = 3200
  onload: (() => void) | null = null
  set src(value: string) {
    requested.push(value)
    if (holdImages) pendingImages.push(() => this.onload?.())
    else queueMicrotask(() => this.onload?.())
  }
}

function Probe({ surface, rev }: { surface: HTMLElement; rev: string }) {
  const tile = useStaticZoomTile(URL_, surface, 0, 0, 390, 844, true, 0.8, rev)
  return <span data-testid="tile" data-url={tile?.url ?? ''} />
}

describe('CHE-12843 a tile is never shown for another build', () => {
  let root: Root
  let container: HTMLDivElement
  let surface: HTMLElement
  const shown = () => container.querySelector('[data-testid="tile"]')!.getAttribute('data-url')
  const settle = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    requested.length = 0
    vi.stubGlobal('Image', FakeImage)
    const stage = document.createElement('div')
    stage.className = 'stage'
    Object.defineProperty(stage, 'clientWidth', { value: 800 })
    Object.defineProperty(stage, 'clientHeight', { value: 600 })
    const frameEl = document.createElement('div')
    surface = document.createElement('div')
    frameEl.append(surface)
    stage.append(frameEl)
    document.body.append(stage)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    /* a fixed 400% zoom: the tile is wanted, and nothing here moves the camera */
    useStore.setState({ viewport: { x: 0, y: 0, zoom: 4 } })
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('drops the visible tile and asks for a new one, tagged with the new revision, at the same zoom', async () => {
    await act(async () => root.render(<Probe surface={surface} rev="" />))
    await settle()
    const first = shown()!
    expect(first).toContain('tile?screen=Home')
    expect(first).not.toContain('rev=')

    const before = requested.length
    await act(async () => root.render(<Probe surface={surface} rev="b2.0" />))
    /* the old build's tile is gone at once, before the new one has arrived */
    expect(shown()).toBe('')
    await settle()
    const second = shown()!
    expect(second).toContain('rev=b2.0')
    expect(second).not.toBe(first)
    expect(requested.length).toBeGreaterThan(before)
    expect(requested.at(-1)).toBe(second)
  })

  it('treats Refresh as a new revision even when the build did not move', async () => {
    await act(async () => root.render(<Probe surface={surface} rev="b1.0" />))
    await settle()
    const first = shown()!
    await act(async () => root.render(<Probe surface={surface} rev="b1.1" />))
    expect(shown()).toBe('')
    await settle()
    expect(shown()).toContain('rev=b1.1')
    expect(shown()).not.toBe(first)
  })

  it('keys the backdrop and the static snapshot by the revision too', () => {
    useStore.setState({ mountFrames: { f1: emptyMountState(URL_) } })
    expect(mountRevOf('f1')).toBe('')
    applyMountMessage('f1', { protocol: 'doop-mount/v1', type: 'mount:ready' } as never)
    useStore.getState().patchMountFrame('f1', { buildId: 'b2' })
    expect(mountRevOf('f1')).toBe('b2.0')
    useStore.getState().patchMountFrame('f1', { reloadNonce: 3 })
    expect(mountRevOf('f1')).toBe('b2.3')
    expect(getMountBackdropUrl('f1', FRAME_URL)).toBeNull()
    expect(staticTileUrlFor(URL_, 0, 0, 8, 8, 4, 'b2.3')).toContain('&rev=b2.3')
  })
})

const FRAME_URL = URL_ // the one mount URL both suites use

describe('CHE-12843 a visible backdrop is never shown for another build', () => {
  let root: Root
  let container: HTMLDivElement
  const backdrop = () => container.querySelector<HTMLImageElement>('[data-testid="mount-backdrop"]')
  const flush = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
  }
  const mountFrame = () =>
    act(async () =>
      root.render(<NeutralMountFrame frameId="f1" url={FRAME_URL} title="Compose" width={390} height={844} />),
    )

  beforeEach(() => {
    vi.useFakeTimers()
    requested.length = 0
    pendingImages.length = 0
    holdImages = false
    vi.stubGlobal('Image', FakeImage)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    )
    useStore.setState({ viewport: { x: 0, y: 0, zoom: 0.5 }, mountFrames: { f1: emptyMountState(FRAME_URL) } })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    holdImages = false
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([
    ['a new build', { buildId: 'b2' }, 'b2.0'],
    ['a Refresh', { reloadNonce: 1 }, '.1'],
  ])('on %s the old image goes first, and the new one carries the new revision', async (_name, patch, rev) => {
    useStore.getState().patchMountFrame('f1', { buildId: 'b1' })
    await mountFrame()
    await flush()
    /* a real backdrop is on screen, and the reader of the backdrop agrees */
    const first = backdrop()
    expect(first).not.toBeNull()
    expect(first!.getAttribute('src')).toContain('snapshots/Home.png?rev=b1.0')
    expect(getMountBackdropUrl('f1', FRAME_URL)).toBe(first!.getAttribute('src'))

    holdImages = true
    await act(async () => {
      useStore.getState().patchMountFrame('f1', patch)
    })
    /* the new picture has been asked for but has not arrived: nothing from the old revision may be shown */
    expect(backdrop()).toBeNull()
    expect(getMountBackdropUrl('f1', FRAME_URL)).toBeNull()
    expect(requested.at(-1)).toContain(`rev=${rev === '.1' ? 'b1.1' : rev}`)

    await act(async () => {
      releaseImages()
    })
    await flush()
    const expected = rev === '.1' ? 'b1.1' : rev
    expect(backdrop()!.getAttribute('src')).toContain(`snapshots/Home.png?rev=${expected}`)
    expect(backdrop()!.getAttribute('src')).not.toBe(first!.getAttribute('src'))
    expect(getMountBackdropUrl('f1', FRAME_URL)).toBe(backdrop()!.getAttribute('src'))
  })
})
