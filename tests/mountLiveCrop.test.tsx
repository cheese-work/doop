// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyMountMessage,
  emptyMountState,
  registerMountWindow,
  requestMountSnapshot,
  resetMountBridgeForTests,
  setMountViewportCrop,
  type MountViewportCrop,
} from '../src/lib/neutralMountBridge'
import { counterZoom } from '../src/lib/layoutZoom'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../src/lib/api', () => ({ api: { updateFrame: vi.fn(async () => ({})) } }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const { NeutralMountFrame, resetDesktopLiveSlotsForTests } = await import('../src/components/NeutralMountFrame')
const { useStore } = await import('../src/lib/store')

/* CHE-13044 S3: the live client crop. A Compose screen route (not `.html`), a frame far bigger than the stage so the
   crop has a visible part, an overhang and room to pan. */
const URL_ = '/api/mounts/apps/demo/main/?screen=Home'
const FRAME = { width: 2400, height: 1600 }
const STAGE = { width: 1920, height: 1080 }
const K = 4

const requested: string[] = []
class FakeImage {
  naturalWidth = 1600
  naturalHeight = 3200
  onload: (() => void) | null = null
  set src(value: string) {
    requested.push(value)
    queueMicrotask(() => this.onload?.())
  }
}

interface Posted {
  type: string
  crop?: MountViewportCrop | null
  at: number
}

describe('CHE-13044 S3 useLiveClientCrop', () => {
  let root: Root
  let stage: HTMLDivElement
  let host: HTMLDivElement
  let posted: Posted[]
  const post = (message: { type: string; crop?: MountViewportCrop | null }) =>
    posted.push({ type: message.type, crop: message.crop, at: Date.now() })
  const crops = () => posted.filter((m) => m.type === 'host:setViewportCrop')
  const iframe = () => host.querySelector<HTMLIFrameElement>('[data-testid="neutral-extension-mount"]')!
  const viewport = () => host.querySelector<HTMLElement>('[data-testid="neutral-mount-viewport"]')!
  const settle = async (ms = 200) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  const setCamera = (zoom: number, panX = 500, panY = 300) =>
    act(() => useStore.getState().setViewport({ x: -zoom * panX, y: -zoom * panY, zoom }))

  /** Mount the frame, give it a window that records what the host posts, and say it is ready. */
  async function open(caps: string[] = ['viewportCrop'], props: Partial<Parameters<typeof NeutralMountFrame>[0]> = {}) {
    await act(async () =>
      root.render(
        <NeutralMountFrame
          frameId="f1"
          url={URL_}
          title="Compose"
          x={0}
          y={0}
          {...FRAME}
          layoutZoom={K}
          selected
          {...props}
        />,
      ),
    )
    registerMountWindow('f1', { postMessage: (message: { type: string }) => post(message) } as unknown as Window)
    await act(async () => {
      applyMountMessage('f1', {
        type: 'mount:ready',
        preview: 'x',
        viewport: { width: FRAME.width, height: FRAME.height },
        capabilities: caps,
      } as never)
    })
    await settle()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    requested.length = 0
    posted = []
    resetMountBridgeForTests()
    resetDesktopLiveSlotsForTests()
    vi.stubGlobal('Image', FakeImage)
    vi.stubGlobal(
      'fetch',
      /* the preview page itself is served; every picture request is 404 */
      vi.fn(async (url: string) =>
        String(url) === URL_ || String(url).startsWith(`${URL_}&v=`)
          ? new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
          : new Response('', { status: 404 }),
      ),
    )
    stage = document.createElement('div')
    stage.className = 'stage'
    Object.defineProperty(stage, 'clientWidth', { value: STAGE.width })
    Object.defineProperty(stage, 'clientHeight', { value: STAGE.height })
    host = document.createElement('div')
    stage.append(host)
    document.body.append(stage)
    root = createRoot(host)
    useStore.getState().setCanvas({
      id: 'c1',
      name: 'c',
      frames: [{ id: 'f1', canvasId: 'c1', name: 'm', html: '', x: 0, y: 0, ...FRAME }],
    } as never)
    useStore.setState({
      mountFrames: { f1: emptyMountState(URL_) },
      viewport: { x: -3.34 * 500, y: -3.34 * 300, zoom: 3.34 },
      tool: 'select',
    })
  })

  afterEach(() => {
    act(() => root.unmount())
    stage.remove()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('at 334% posts a crop with the frame as its base, and lays the frame out from it', async () => {
    await open()
    const sent = crops().at(-1)!.crop!
    expect(sent).toMatchObject({ baseWidth: FRAME.width, baseHeight: FRAME.height })
    expect(sent.scale).toBeGreaterThanOrEqual(3.34)
    expect(useStore.getState().mountFrames.f1!.appliedCrop).toEqual(sent)
    expect(iframe().getAttribute('data-mount-crop')).toBe(
      `${sent.x},${sent.y},${sent.width},${sent.height}@${sent.scale}`,
    )
    /* RC-249: the window holds the crop, and keeps one size for as long as the crop is live */
    expect(parseFloat(iframe().style.width)).toBeGreaterThanOrEqual(Math.round(sent.width * sent.scale))
    expect(parseFloat(iframe().style.height)).toBeGreaterThanOrEqual(Math.round(sent.height * sent.scale))
  })

  /* RC-249: a Compose mount rebuilds its GPU context (every shader compiled again, about a second in software GL) each
     time its canvas changes size, and its canvas follows its window. Sized to each crop, the window changed at every
     6% zoom step and at every pan crop clipped by the frame's edge, so fast zoom and pan stalled the page. */
  it('keeps the mount window one size while the camera zooms and pans above 100%', async () => {
    await open()
    const size = () => `${iframe().style.width}x${iframe().style.height}`
    const first = size()
    const content = new Set<string>()
    for (const [zoom, panX, panY] of [
      [3.34, 500, 300],
      [4.1, 520, 320],
      [6.5, 900, 700],
      [11, 1500, 1100],
      [16, 2300, 1500],
      [2.2, 0, 0],
      [1.2, 60, 40],
    ] as const) {
      await setCamera(zoom, panX, panY)
      await settle(400)
      const sent = crops().at(-1)!.crop!
      expect(useStore.getState().mountFrames.f1!.appliedCrop).toEqual(sent)
      content.add(`${Math.round(sent.width * sent.scale)}x${Math.round(sent.height * sent.scale)}`)
      expect(parseFloat(iframe().style.width)).toBeGreaterThanOrEqual(Math.round(sent.width * sent.scale))
      expect(parseFloat(iframe().style.height)).toBeGreaterThanOrEqual(Math.round(sent.height * sent.scale))
      expect(size(), `at ${zoom}`).toBe(first)
    }
    expect(content.size).toBeGreaterThan(4)
  })

  it('puts left/top on the wrapper and zoom + transform on the iframe, never left/top beside zoom', async () => {
    await open()
    const sent = crops().at(-1)!.crop!
    const wrapper = iframe().parentElement as HTMLElement
    expect(wrapper).not.toBe(viewport())
    expect(viewport().contains(wrapper)).toBe(true)
    expect(sent.x).toBeGreaterThan(0)
    expect(wrapper.style.position).toBe('absolute')
    expect(wrapper.style.left).toBe(`${sent.x}px`)
    expect(wrapper.style.top).toBe(`${sent.y}px`)
    expect(wrapper.style.width).toBe(`${sent.width}px`)
    expect(wrapper.getAttribute('style')).not.toMatch(/zoom/)
    const own = iframe().getAttribute('style') ?? ''
    expect(own).toMatch(/zoom/)
    expect(own).not.toMatch(/(^|;)\s*(left|top)\s*:/)
    expect(iframe().style.transform).toBe(`scale(${K / sent.scale})`)
    expect(iframe().style.getPropertyValue('zoom')).toBe(String(counterZoom(K)))
    /* the outer viewport clips whatever the wrapper holds */
    expect(viewport().style.position).toBe('relative')
    expect(viewport().style.overflow).toBe('hidden')
  })

  it('asks for no server tile while the crop is live', async () => {
    await open()
    expect(requested.filter((u) => u.includes('tile?'))).toEqual([])
    expect(host.querySelector('[data-testid="mount-crop-tile"]')).toBeNull()
    expect(host.querySelector('[data-testid="screen-space-zoom-tile"]')).toBeNull()
  })

  it('keeps the iframe element, and posts crop null, when the camera returns to 100%', async () => {
    await open()
    const before = iframe()
    expect(crops().at(-1)!.crop).not.toBeNull()
    await setCamera(1, 0, 0)
    await settle()
    expect(crops().at(-1)!.crop).toBeNull()
    expect(useStore.getState().mountFrames.f1!.appliedCrop).toBeNull()
    expect(iframe()).toBe(before)
    expect(iframe().style.width).toBe(`${FRAME.width}px`)
    expect(iframe().hasAttribute('data-mount-crop')).toBe(false)
    expect((iframe().parentElement as HTMLElement).style.left).toBe('')
  })

  it('posts crop null at zoom 1.0 without ever having sent a crop only when there is something to clear', async () => {
    useStore.setState({ viewport: { x: 0, y: 0, zoom: 1 } })
    await open()
    expect(crops()).toEqual([])
    expect(iframe().hasAttribute('data-mount-crop')).toBe(false)
  })

  it('falls back to a server tile and posts no crop when the mount does not advertise viewportCrop', async () => {
    await open([])
    expect(crops()).toEqual([])
    expect(iframe().hasAttribute('data-mount-crop')).toBe(false)
    expect(requested.some((u) => u.includes('tile?'))).toBe(true)
  })

  it('posts no crop on constrained WebKit', async () => {
    const ua = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1',
    })
    try {
      await open()
      expect(crops()).toEqual([])
      expect(iframe()?.hasAttribute('data-mount-crop') ?? false).toBe(false)
    } finally {
      if (ua) Object.defineProperty(window.navigator, 'userAgent', ua)
      else delete (window.navigator as { userAgent?: string }).userAgent
    }
  })

  it('posts no crop for a hidden frame, and takes it back when the frame is hidden', async () => {
    await open()
    expect(crops().at(-1)!.crop).not.toBeNull()
    await act(async () =>
      root.render(
        <NeutralMountFrame
          frameId="f1"
          url={URL_}
          title="Compose"
          x={0}
          y={0}
          {...FRAME}
          layoutZoom={K}
          selected
          hidden
        />,
      ),
    )
    await settle()
    expect(crops().at(-1)!.crop).toBeNull()
  })

  it('keeps the full-frame layout when the crop is refused (no window to send it to)', async () => {
    await act(async () =>
      root.render(
        <NeutralMountFrame frameId="f1" url={URL_} title="Compose" x={0} y={0} {...FRAME} layoutZoom={K} selected />,
      ),
    )
    registerMountWindow('f1', null)
    await act(async () => {
      applyMountMessage('f1', {
        type: 'mount:ready',
        preview: 'x',
        viewport: { width: FRAME.width, height: FRAME.height },
        capabilities: ['viewportCrop'],
      } as never)
    })
    await settle()
    expect(useStore.getState().mountFrames.f1!.appliedCrop).toBeNull()
    expect(iframe().hasAttribute('data-mount-crop')).toBe(false)
    expect(iframe().style.width).toBe(`${FRAME.width}px`)
    expect((iframe().parentElement as HTMLElement).style.left).toBe('')
  })

  it('posts at least once per 100 ms while the camera moves every 16 ms', async () => {
    await open()
    const start = Date.now()
    const first = crops().length
    for (let i = 1; i <= 60; i++) {
      await setCamera(3.34, 500 + i * 18)
      await settle(16)
    }
    const end = Date.now()
    const times = crops()
      .slice(first)
      .map((m) => m.at)
    expect(times.length).toBeGreaterThan(5)
    for (let t = start; t + 100 <= end; t += 100) {
      expect(
        times.some((at) => at >= t && at < t + 100 + 16),
        `no crop posted between +${t - start} and +${t - start + 100} ms`,
      ).toBe(true)
    }
  })

  it('does not post again while the visible part stays inside the crop', async () => {
    await open()
    const count = crops().length
    await setCamera(3.34, 502)
    await settle()
    expect(crops().length).toBe(count)
  })

  it('keeps the full-frame picture under the crop while a backdrop exists', async () => {
    await open()
    await settle()
    const underlay = host.querySelector<HTMLImageElement>('[data-testid="mount-crop-underlay"]')
    expect(underlay).not.toBeNull()
    expect(underlay!.getAttribute('src')).toContain('snapshots/Home.png')
    /* under the crop wrapper in paint order, inside the clipped viewport */
    expect(viewport().contains(underlay)).toBe(true)
    expect(underlay!.compareDocumentPosition(iframe()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await setCamera(1, 0, 0)
    await settle()
    expect(host.querySelector('[data-testid="mount-crop-underlay"]')).toBeNull()
  })
  it('goes back to a server tile when the crop budget refuses it, and to the crop when room frees', async () => {
    /* another frame holds nearly all of the 48 MP budget */
    useStore.setState((st) => ({ mountFrames: { ...st.mountFrames, hog: emptyMountState(URL_) } }))
    useStore.getState().patchMountFrame('hog', { capabilities: ['viewportCrop'] })
    registerMountWindow('hog', { postMessage: () => {} } as unknown as Window)
    expect(
      setMountViewportCrop('hog', {
        x: 0,
        y: 0,
        width: 4000,
        height: 3000,
        scale: 1.99,
        baseWidth: 4000,
        baseHeight: 3000,
      }),
    ).toBe(true)
    await open()
    expect(crops()).toEqual([])
    expect(iframe().hasAttribute('data-mount-crop')).toBe(false)
    await settle(600)
    /* the tile path is back for this frame */
    expect(requested.some((u) => u.includes('tile?'))).toBe(true)

    act(() => {
      setMountViewportCrop('hog', null)
    })
    await settle()
    expect(crops().at(-1)?.crop).not.toBeNull()
    expect(iframe().hasAttribute('data-mount-crop')).toBe(true)
    expect(host.querySelector('[data-testid="mount-crop-tile"], [data-testid="screen-space-zoom-tile"]')).toBeNull()
  })

  it('keeps tiles off while an export holds the crop off the wire', async () => {
    await open()
    requested.length = 0
    let png: Blob | null | undefined
    const exporting = requestMountSnapshot('f1', 1, 8000, 'fullFrame').then((b) => (png = b))
    await settle(50)
    expect(png).toBeUndefined()
    expect(requested.filter((u) => u.includes('tile?'))).toEqual([])
    expect(host.querySelector('[data-testid="mount-crop-tile"], [data-testid="screen-space-zoom-tile"]')).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8100)
    })
    await exporting
  })
})
