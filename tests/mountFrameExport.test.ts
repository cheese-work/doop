// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Frame } from '../shared/types'
import {
  copyFrameImageUrl,
  copyFramePng,
  downloadFrameExport,
  downloadFramesPdf,
  isMountFrame,
  pinFrameReference,
} from '../src/lib/frameExport'
import { clearMountSnapshots, setMountSnapshot } from '../src/lib/mountKeepAlive'
import { requestMountSnapshot } from '../src/lib/neutralMountBridge'
import { rasterizeFrame } from '../src/lib/frameRaster'
import { api } from '../src/lib/api'
import { useStore } from '../src/lib/store'
import { wakeMount, wokenMounts } from '../src/lib/mountWake'
import { canEncodeWebp, reencodePng, WebpTooLargeError } from '../src/lib/imageEncode'

/* the live page answers (or not); the browser's own render and the server must never be asked for a mount */
vi.mock('../src/lib/neutralMountBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/neutralMountBridge')>()),
  requestMountSnapshot: vi.fn(),
}))
vi.mock('../src/lib/frameRaster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/frameRaster')>()),
  rasterizeFrame: vi.fn(async () => new Blob(['static'], { type: 'image/png' })),
}))

const mountFrame: Frame = {
  id: 'mf',
  canvasId: 'canvas',
  name: 'Live screen',
  x: 0,
  y: 0,
  width: 200,
  height: 100,
  html: '<!doctype html><html><head><meta name="doop-extension-mount" content="https://x.test/m"></head><body></body></html>',
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'me',
}
const plainFrame: Frame = { ...mountFrame, id: 'pf', html: '<p>hi</p>' }
const png = () => new Blob(['live-png'], { type: 'image/png' })

let clicked: HTMLAnchorElement[]
beforeEach(() => {
  clicked = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this)
  })
  URL.createObjectURL = vi.fn(() => 'blob:export')
  URL.revokeObjectURL = vi.fn()
  vi.stubGlobal('fetch', vi.fn())
  vi.mocked(requestMountSnapshot).mockReset()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useStore.setState({ notice: null })
})

function clipboard() {
  const written: Blob[] = []
  const write = vi.fn(async (items: ClipboardItem[]) => {
    for (const item of items) {
      const type = (item as unknown as { types: string[] }).types[0]!
      written.push(await item.getType(type))
    }
  })
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { clipboard: { write, writeText } })
  vi.stubGlobal(
    'ClipboardItem',
    class {
      readonly types: string[]
      private readonly items: Record<string, Promise<Blob>>
      constructor(items: Record<string, Promise<Blob>>) {
        this.items = items
        this.types = Object.keys(items)
      }
      getType(type: string) {
        return this.items[type]!
      }
    },
  )
  return { write, writeText, written }
}

describe('a live mount frame', () => {
  it('a frame at rest, with no live page to ask, exports the picture it shows (RC-301)', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(null)
    setMountSnapshot('mf', '/snapshots/Live.png')
    vi.mocked(fetch).mockResolvedValue(new Response(png()))
    try {
      await downloadFrameExport(mountFrame, 'png')
    } finally {
      clearMountSnapshots()
    }
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/snapshots/Live.png')
    expect(clicked).toHaveLength(1)
  })

  it('names a picture at rest by its own scale, not the one asked for, and says it is one (RC-448)', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(null)
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 200, height: 100 })),
    )
    setMountSnapshot('mf', '/snapshots/Live.png')
    vi.mocked(fetch).mockResolvedValue(new Response(png()))
    try {
      await downloadFrameExport(mountFrame, 'png', 2)
    } finally {
      clearMountSnapshots()
    }
    expect(clicked.map((a) => a.download)).toEqual(['Live screen.png'])
    expect(useStore.getState().notice?.text).toMatch(/at rest/)
  })

  it('wakes a mount at rest on the open page and saves its live PNG (RC-448)', async () => {
    vi.mocked(requestMountSnapshot).mockImplementation(async () => (wokenMounts().has('mf') ? png() : null))
    useStore.setState({
      canvas: { id: 'canvas', name: 'c', frames: [mountFrame] } as never,
      mountFrames: { mf: { ready: true } } as never,
    })
    try {
      await downloadFrameExport(mountFrame, 'png', 3)
    } finally {
      useStore.setState({ canvas: null, mountFrames: {} })
    }
    expect(clicked.map((a) => a.download)).toEqual(['Live screen@3x.png'])
    expect(wokenMounts().size).toBe(0)
  })

  it('keeps a woken mount live until every export of it is done (RC-448)', async () => {
    vi.useFakeTimers()
    /* the page only answers while something keeps it awake, as culling does */
    vi.mocked(requestMountSnapshot).mockImplementation(async () =>
      wokenMounts().has('mf') && useStore.getState().mountFrames.mf?.ready ? png() : null,
    )
    useStore.setState({ canvas: { id: 'canvas', name: 'c', frames: [mountFrame] } as never, mountFrames: {} })
    try {
      const first = downloadFrameExport(mountFrame, 'png')
      await vi.advanceTimersByTimeAsync(100)
      const second = downloadFrameExport(mountFrame, 'png')
      await vi.advanceTimersByTimeAsync(100)
      useStore.setState({ mountFrames: { mf: { ready: true } } as never })
      await vi.advanceTimersByTimeAsync(2000)
      await Promise.all([first, second])
    } finally {
      vi.useRealTimers()
      useStore.setState({ canvas: null, mountFrames: {} })
    }
    expect(clicked).toHaveLength(2)
    expect(fetch).not.toHaveBeenCalled()
    expect(wokenMounts().size).toBe(0)
  })

  it('a release called twice drops only its own lease (RC-448)', () => {
    const first = wakeMount('mf')
    const second = wakeMount('mf')
    first()
    first()
    expect(wokenMounts().has('mf')).toBe(true)
    second()
    expect(wokenMounts().size).toBe(0)
  })

  it('names a live PNG by the density the mount drew, not the one asked for (RC-448)', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(png())
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: mountFrame.width, height: mountFrame.height })),
    )
    await downloadFrameExport(mountFrame, 'png', 2)
    expect(clicked.map((a) => a.download)).toEqual(['Live screen.png'])
    expect(useStore.getState().notice?.text).toMatch(/draws at 1x/)
  })

  it('says the live screen did not load when there is no picture either (RC-448)', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(null)
    await downloadFrameExport(mountFrame, 'png')
    expect(useStore.getState().notice?.text).toMatch(/did not load/)
  })

  it('on iPad says to select the frame instead of waiting for a page that cannot wake (RC-448)', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', maxTouchPoints: 5 })
    vi.mocked(requestMountSnapshot).mockResolvedValue(null)
    useStore.setState({ canvas: { id: 'canvas', name: 'c', frames: [mountFrame] } as never, mountFrames: {} })
    try {
      /* real timers: a wake would outlast the test's own timeout */
      await downloadFrameExport(mountFrame, 'png')
    } finally {
      useStore.setState({ canvas: null })
    }
    expect(useStore.getState().notice?.text).toMatch(/Hand tool/)
    expect(wokenMounts().size).toBe(0)
  })

  it('refuses a PDF holding a live screen before asking the server (RC-448)', async () => {
    await downloadFramesPdf('canvas', [plainFrame, mountFrame])
    expect(fetch).not.toHaveBeenCalled()
    expect(useStore.getState().notice?.text).toMatch(/can’t include live screens/)
  })

  it('is told from a plain one by its declared mount', () => {
    expect(isMountFrame(mountFrame)).toBe(true)
    expect(isMountFrame(plainFrame)).toBe(false)
  })

  it('downloads the live PNG from the mount at the chosen scale, never the server or a static render', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(png())
    await downloadFrameExport(mountFrame, 'png', 3)
    expect(requestMountSnapshot).toHaveBeenCalledWith('mf', 3, undefined, 'fullFrame')
    expect(fetch).not.toHaveBeenCalled()
    expect(rasterizeFrame).not.toHaveBeenCalled()
    expect(clicked.map((a) => a.download)).toEqual(['Live screen@3x.png'])
    expect(useStore.getState().notice).toMatchObject({ busy: false })
  })

  it('reports a mount that does not answer instead of saving a blank file', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(null)
    await downloadFrameExport(mountFrame, 'png')
    expect(clicked).toHaveLength(0)
    expect(useStore.getState().notice?.text).toMatch(/PNG/)
  })

  it('has no SVG: the live page is not a document to inline', async () => {
    await downloadFrameExport(mountFrame, 'svg')
    expect(requestMountSnapshot).not.toHaveBeenCalled()
    expect(clicked).toHaveLength(0)
  })

  it('copies the live PNG to the clipboard as image/png', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(png())
    const { written } = clipboard()
    await copyFramePng(mountFrame)
    expect(requestMountSnapshot).toHaveBeenCalledWith('mf', 2, undefined, 'fullFrame')
    expect(written).toHaveLength(1)
    expect(written[0]!.type).toBe('image/png')
    expect(await written[0]!.text()).toBe('live-png')
    expect(fetch).not.toHaveBeenCalled()
    expect(useStore.getState().notice).toMatchObject({ busy: false })
  })

  it('says so when the live PNG cannot be copied', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(null)
    clipboard()
    await copyFramePng(mountFrame)
    expect(useStore.getState().notice?.text).toBe('Couldn’t copy the PNG')
  })

  it('Copy image URL uploads the snapshot and copies its permanent address', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(png())
    const upload = vi
      .spyOn(api, 'uploadAsset')
      .mockResolvedValue({ url: 'https://doop.test/a/abc.png', mime: 'image/png', size: 8 })
    const { written } = clipboard()
    await copyFrameImageUrl(mountFrame, 2)
    expect(upload).toHaveBeenCalledWith('canvas', expect.any(Blob))
    expect(await written[0]!.text()).toBe('https://doop.test/a/abc.png')
  })

  it('Copy image URL fails visibly when there is no snapshot to upload', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(null)
    const upload = vi.spyOn(api, 'uploadAsset')
    clipboard()
    await expect(copyFrameImageUrl(mountFrame, 2)).rejects.toThrow()
    expect(upload).not.toHaveBeenCalled()
  })

  it('Pin as reference pins the uploaded snapshot through the existing reference route', async () => {
    vi.mocked(requestMountSnapshot).mockResolvedValue(png())
    vi.spyOn(api, 'uploadAsset').mockResolvedValue({ url: 'https://doop.test/a/abc.png', mime: 'image/png', size: 8 })
    const pin = vi.spyOn(api, 'pinReference').mockResolvedValue(undefined as never)
    await pinFrameReference(mountFrame)
    expect(pin).toHaveBeenCalledWith('canvas', 'mf', 'https://doop.test/a/abc.png')
  })
})

describe('a plain frame is unchanged', () => {
  it('copies the server image address and pins the frame itself', async () => {
    const { writeText } = clipboard()
    await copyFrameImageUrl(plainFrame, 2)
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/i/pf.png?scale=2`)
    const pin = vi.spyOn(api, 'pinReference').mockResolvedValue(undefined as never)
    await pinFrameReference(plainFrame)
    expect(pin).toHaveBeenCalledWith('canvas', 'pf')
    expect(requestMountSnapshot).not.toHaveBeenCalled()
  })
})

/* a browser without a WebP encoder answers PNG whatever was asked */
describe('WebP encoding', () => {
  function browser(side: number) {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: side, height: 10, close: () => {} })),
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA==')
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {} } as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(png()))
  }

  it('is off, and never saves a PNG under a WebP name (RC-448)', async () => {
    browser(10)
    expect(canEncodeWebp()).toBe(false)
    await expect(reencodePng(png(), 'image/webp', 0.9)).rejects.toThrow('encode failed')
  })

  it('tells a side over the format limit from a missing encoder (RC-448)', async () => {
    browser(16_384)
    await expect(reencodePng(png(), 'image/webp', 0.9)).rejects.toBeInstanceOf(WebpTooLargeError)
  })
})
