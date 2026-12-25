// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeCanvasScaleCompensation,
  installMountBridge,
  mountPageBackground,
  registerMountPageError,
  registerMountWindow,
  resetMountBridgeForTests,
} from '../src/lib/neutralMountBridge'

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

  it('passes on that the mount answered with an error', () => {
    const onError = vi.fn()
    registerMountPageError('iso', onError)
    say({ type: 'page:error' })
    expect(onError).toHaveBeenCalledOnce()
  })
})
