// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeCanvasScaleCompensation,
  emptyMountState,
  installMountBridge,
  mountPageBackground,
  registerMountWindow,
  resetMountBridgeForTests,
  sendToMount,
  setMountViewportCrop,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import { MOUNT_PAGE_PROTOCOL, mountPageBridge } from '../shared/mountPage'

describe('an isolated mount page (RC-549)', () => {
  const win = { postMessage: vi.fn() } as unknown as Window
  const say = (data: object) =>
    window.dispatchEvent(
      new MessageEvent('message', { source: win, data: { protocol: 'doop-page/v1', ...data } as object }),
    )
  const state = {
    type: 'page:state',
    canvas: { width: 600, height: 400, clientWidth: 100, clientHeight: 100 },
    dpr: 2,
    innerWidth: 100,
    innerHeight: 100,
    background: 'rgb(1, 2, 3)',
  }

  beforeEach(() => {
    resetMountBridgeForTests()
    installMountBridge()
    registerMountWindow('iso', win)
  })

  it('takes the canvas size and background from what the page reports', () => {
    say(state)
    expect(computeCanvasScaleCompensation(win)).toMatchObject({ x: 3, y: 2, bufW: 300, bufH: 200 })
    expect(mountPageBackground(win)).toBe('rgb(1, 2, 3)')
  })

  it('takes no CSS but a colour, and no report with a bad number', () => {
    say({ ...state, background: 'url(https://evil.example/x)' })
    expect(mountPageBackground(win)).toBe('')
    say({ ...state, dpr: 'two', background: 'rgb(9, 9, 9)' })
    expect(mountPageBackground(win)).toBe('')
  })
  it('holds no more of the crop budget than it was granted, whatever size it says its canvas is', () => {
    registerMountWindow('other', { postMessage: vi.fn() } as unknown as Window)
    for (const id of ['iso', 'other']) {
      const mount = emptyMountState('/api/mounts/apps/demo/main/')
      mount.capabilities = ['viewportCrop']
      useStore.setState((st) => ({ mountFrames: { ...st.mountFrames, [id]: mount } }))
    }
    const crop = { x: 0, y: 0, width: 1000, height: 1000, scale: 1, baseWidth: 1000, baseHeight: 1000 }
    expect(setMountViewportCrop('iso', crop)).toBe(true)
    /* 64 MP, more than the whole budget */
    say({ ...state, canvas: { width: 8000, height: 8000, clientWidth: 1000, clientHeight: 1000 } })
    expect(setMountViewportCrop('other', crop)).toBe(true)
  })

  it('gives back the GPU memory of a canvas inside a shadow root when its page goes away', () => {
    const parent = window.parent
    Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage: vi.fn() } })
    const loseContext = vi.fn()
    const canvas = document.createElement('canvas')
    canvas.getContext = (() => ({ getExtension: () => ({ loseContext }) })) as unknown as typeof canvas.getContext
    const host = document.body.appendChild(document.createElement('div'))
    host.attachShadow({ mode: 'open' }).appendChild(canvas)
    mountPageBridge(MOUNT_PAGE_PROTOCOL, false)
    window.dispatchEvent(new Event('pagehide'))
    expect(loseContext).toHaveBeenCalledOnce()
    expect([canvas.width, canvas.height]).toEqual([1, 1])
    host.remove()
    Object.defineProperty(window, 'parent', { configurable: true, value: parent })
  })
})

it('binds the mount pipe to the assigned origin across changes to a window document', () => {
  resetMountBridgeForTests()
  installMountBridge()
  const postMessage = vi.fn()
  const source = { postMessage } as unknown as Window
  const origin = 'https://mount.test'
  registerMountWindow('pinned', source, origin)
  const report = (senderOrigin: string, background: string) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source,
        origin: senderOrigin,
        data: {
          protocol: MOUNT_PAGE_PROTOCOL,
          type: 'page:state',
          canvas: null,
          dpr: 1,
          innerWidth: 300,
          innerHeight: 200,
          background,
        },
      }),
    )
  report(origin, 'rgb(1, 2, 3)')
  expect(mountPageBackground(source)).toBe('rgb(1, 2, 3)')
  report('https://other.test', 'rgb(4, 5, 6)')
  expect(mountPageBackground(source)).toBe('rgb(1, 2, 3)')
  expect(
    sendToMount('pinned', {
      type: 'host:applySource',
      reqId: 'draft',
      filePath: 'example.txt',
      content: 'control',
      baseSha256: 'base',
    }),
  ).toBe(true)
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'host:applySource' }), origin)
})
