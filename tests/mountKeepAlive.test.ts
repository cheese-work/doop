// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EMPTY_KEEP_ALIVE,
  MOUNT_KEEP_ALIVE_MAX,
  getMountSnapshotUrl,
  mountPictureOutdated,
  mountPictureStale,
  captureMountSnapshot,
  setMountSnapshot,
  reduceKeepAlive,
  resetMountKeepAliveForTests,
  resumeMountFrame,
  suspendMountFrame,
  type KeepAliveFrame,
} from '../src/lib/mountKeepAlive'
import {
  MOUNT_PROTOCOL,
  applyMountMessage,
  emptyMountState,
  installMountBridge,
  parseMountMessage,
  registerMountWindow,
  requestMountSnapshot,
  resetMountBridgeForTests,
  switchMountScreen,
} from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import { api } from '../src/lib/api'

const f = (id: string, hidden: boolean, mount = true): KeepAliveFrame => ({ id, hidden, mount })

describe('reduceKeepAlive', () => {
  it('keeps a hidden mount frame that has been shown, and releases it when shown again', () => {
    let pool = reduceKeepAlive(EMPTY_KEEP_ALIVE, [f('a', false)])
    expect(pool.seen).toEqual(['a'])
    pool = reduceKeepAlive(pool, [f('a', true)])
    expect(pool.alive).toEqual(['a'])
    pool = reduceKeepAlive(pool, [f('a', false)])
    expect(pool.alive).toEqual([])
    expect(pool.seen).toEqual(['a'])
  })

  it('does not load a frame that was hidden from the start', () => {
    const pool = reduceKeepAlive(EMPTY_KEEP_ALIVE, [f('a', true)])
    expect(pool.alive).toEqual([])
  })

  it('returns the same pool when nothing changed, so a render cannot loop', () => {
    const pool = reduceKeepAlive(EMPTY_KEEP_ALIVE, [f('a', false)])
    expect(reduceKeepAlive(pool, [f('a', false)])).toBe(pool)
  })

  it('ignores frames that are not mounts and drops a frame that stops being one', () => {
    let pool = reduceKeepAlive(EMPTY_KEEP_ALIVE, [f('a', false), f('plain', false, false)])
    expect(pool.seen).toEqual(['a'])
    pool = reduceKeepAlive(pool, [f('a', true, false)])
    expect(pool).toEqual({ seen: [], alive: [] })
  })

  it('releases the least recently hidden past the cap', () => {
    const ids = Array.from({ length: MOUNT_KEEP_ALIVE_MAX + 2 }, (_, i) => `m${i}`)
    let pool = reduceKeepAlive(
      EMPTY_KEEP_ALIVE,
      ids.map((id) => f(id, false)),
    )
    for (const id of ids)
      pool = reduceKeepAlive(
        pool,
        ids.map((i) => f(i, ids.indexOf(i) <= ids.indexOf(id))),
      )
    expect(pool.alive).toHaveLength(MOUNT_KEEP_ALIVE_MAX)
    /* the last hidden is the most recent; the first two went */
    expect(pool.alive[0]).toBe(ids.at(-1))
    expect(pool.alive).not.toContain('m0')
    expect(pool.alive).not.toContain('m1')
    /* a released frame is loaded fresh when shown: it is no longer "seen" while hidden */
    expect(pool.seen).not.toContain('m0')
  })

  it('forgets a deleted frame', () => {
    let pool = reduceKeepAlive(EMPTY_KEEP_ALIVE, [f('a', false)])
    pool = reduceKeepAlive(pool, [f('a', true)])
    pool = reduceKeepAlive(pool, [])
    expect(pool).toEqual({ seen: [], alive: [] })
  })
})

describe('snapshots and pause on hide', () => {
  let posted: Record<string, unknown>[]
  const win = {
    postMessage: (m: Record<string, unknown>) => {
      posted.push(m)
    },
  } as unknown as Window

  beforeEach(() => {
    posted = []
    resetMountBridgeForTests()
    resetMountKeepAliveForTests()
    URL.createObjectURL = vi.fn(() => 'blob:snap')
    URL.revokeObjectURL = vi.fn()
    useStore.getState().setMountFrame('m', emptyMountState('https://x.test/'))
    registerMountWindow('m', win)
  })
  afterEach(() => vi.useRealTimers())

  it('parses a snapshot answer, accepting a data URL as well as base64', () => {
    const m = parseMountMessage({
      protocol: MOUNT_PROTOCOL,
      type: 'mount:snapshot',
      reqId: 'r',
      png: 'data:image/png;base64,QUJD',
      width: 2,
      height: 3,
    })
    expect(m).toEqual({ type: 'mount:snapshot', reqId: 'r', png: 'QUJD', width: 2, height: 3 })
    expect(parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:snapshot', reqId: 'r' })).toBeNull()
  })

  it('accepts the live mount dataUrl alias and maps wire errors', () => {
    expect(
      parseMountMessage({
        protocol: MOUNT_PROTOCOL,
        type: 'mount:snapshot',
        reqId: 'url',
        dataUrl: 'data:image/png;base64,QUJD',
        width: 2,
        height: 3,
      }),
    ).toEqual({ type: 'mount:snapshot', reqId: 'url', png: 'QUJD', width: 2, height: 3 })
    expect(
      parseMountMessage({ protocol: MOUNT_PROTOCOL, type: 'mount:snapshot', reqId: 'error', error: 'capture failed' }),
    ).toEqual({ type: 'mount:snapshotError', reqId: 'error', message: 'capture failed' })
  })

  it('requestMountSnapshot asks the mount and resolves its PNG bytes', async () => {
    const p = requestMountSnapshot('m', 2)
    const ask = posted.find((x) => x.type === 'host:captureSnapshot')!
    expect(ask).toMatchObject({ protocol: MOUNT_PROTOCOL, frameId: 'm', scale: 2 })
    applyMountMessage('m', {
      type: 'mount:snapshot',
      reqId: ask.reqId as string,
      png: btoa('PNGDATA'),
      width: 1,
      height: 1,
    })
    const blob = await p
    expect(blob?.type).toBe('image/png')
    expect(blob?.size).toBe('PNGDATA'.length)
  })

  it('ignores an answer from another frame', async () => {
    vi.useFakeTimers()
    const p = requestMountSnapshot('m', 1, 50)
    const ask = posted.find((x) => x.type === 'host:captureSnapshot')!
    useStore.getState().setMountFrame('other', emptyMountState('https://y.test/'))
    applyMountMessage('other', {
      type: 'mount:snapshot',
      reqId: ask.reqId as string,
      png: btoa('x'),
      width: 1,
      height: 1,
    })
    await vi.advanceTimersByTimeAsync(60)
    expect(await p).toBeNull()
  })

  it('falls back to null when the mount does not answer, errors, or has no window', async () => {
    vi.useFakeTimers()
    const slow = requestMountSnapshot('m', 1, 50)
    await vi.advanceTimersByTimeAsync(60)
    expect(await slow).toBeNull()
    const refused = requestMountSnapshot('m', 1)
    const ask = posted.filter((x) => x.type === 'host:captureSnapshot').at(-1)!
    applyMountMessage('m', { type: 'mount:snapshotError', reqId: ask.reqId as string, message: 'no' })
    expect(await refused).toBeNull()
    expect(await requestMountSnapshot('nobody', 1)).toBeNull()
  })

  it('suspend pauses the page and caches a snapshot; resume plays only what was playing', async () => {
    suspendMountFrame('m')
    expect(posted.find((x) => x.type === 'host:setPlayback')).toMatchObject({ paused: true })
    const ask = posted.find((x) => x.type === 'host:captureSnapshot')!
    applyMountMessage('m', { type: 'mount:snapshot', reqId: ask.reqId as string, png: btoa('P'), width: 1, height: 1 })
    await vi.waitFor(() => expect(getMountSnapshotUrl('m')).toBe('blob:snap'))

    resumeMountFrame('m')
    expect(posted.filter((x) => x.type === 'host:setPlayback').at(-1)).toMatchObject({ paused: false })

    /* a page the user had paused stays paused */
    posted.length = 0
    useStore.getState().patchMountFrame('m', { playback: { paused: true, rate: 1, frameTimeMs: 0 } })
    suspendMountFrame('m')
    resumeMountFrame('m')
    expect(posted.filter((x) => x.type === 'host:setPlayback').map((x) => x.paused)).toEqual([true])
  })
  const answer = (asked: Record<string, unknown>, text: string) =>
    applyMountMessage('m', {
      type: 'mount:snapshot',
      reqId: asked.reqId as string,
      png: btoa(text),
      width: 1,
      height: 1,
    })

  it('keeps a stale snapshot when a build or a Refresh moves, each on its own', async () => {
    for (const [patch, label] of [
      [{ buildId: 'b2' }, 'new build'],
      [{ reloadNonce: 1 }, 'Refresh'],
    ] as const) {
      resetMountKeepAliveForTests()
      posted.length = 0
      useStore.getState().setMountFrame('m', emptyMountState('https://x.test/'))
      suspendMountFrame('m')
      answer(
        posted.find((x) => x.type === 'host:captureSnapshot')!,
        'old',
      )
      await vi.waitFor(() => expect(getMountSnapshotUrl('m'), label).toBe('blob:snap'))
      useStore.getState().patchMountFrame('m', patch)
      expect(getMountSnapshotUrl('m'), label).toBe('blob:snap')
      expect(mountPictureOutdated('m')).toBe(true)
      expect(getMountSnapshotUrl('m', true)).toBeNull()
      setMountSnapshot('m', 'fresh')
      expect(getMountSnapshotUrl('m', true)).toBe('fresh')
    }
  })

  it('retries a previously failed stale retake after the next build', async () => {
    vi.useFakeTimers()
    useStore.getState().patchMountFrame('m', { ready: true })
    setMountSnapshot('m', 'old', undefined, undefined, undefined, true)
    captureMountSnapshot('m', 1)
    await vi.advanceTimersByTimeAsync(16000)
    expect(getMountSnapshotUrl('m')).toBe('old')
    expect(mountPictureStale('m')).toBe(false)
    useStore.getState().patchMountFrame('m', { buildId: 'next' })
    expect(mountPictureStale('m')).toBe(true)
  })

  it('ignores a capture that answers after the build or Refresh moved on', async () => {
    for (const patch of [{ buildId: 'b2' }, { reloadNonce: 1 }]) {
      resetMountKeepAliveForTests()
      posted.length = 0
      useStore.getState().setMountFrame('m', emptyMountState('https://x.test/'))
      suspendMountFrame('m')
      const ask = posted.find((x) => x.type === 'host:captureSnapshot')!
      useStore.getState().patchMountFrame('m', patch)
      answer(ask, 'late')
      await Promise.resolve()
      await Promise.resolve()
      expect(getMountSnapshotUrl('m')).toBeNull()
      expect(URL.createObjectURL).not.toHaveBeenCalled()
      vi.mocked(URL.createObjectURL).mockClear()
    }
  })

  it('ignores a capture that answers after the frame points at another page', async () => {
    suspendMountFrame('m')
    const ask = posted.find((x) => x.type === 'host:captureSnapshot')!
    useStore.getState().patchMountFrame('m', { url: 'https://y.test/' })
    answer(ask, 'late')
    await Promise.resolve()
    await Promise.resolve()
    expect(getMountSnapshotUrl('m')).toBeNull()
  })
})

describe('RC-447 capture during a warm screen switch', () => {
  beforeEach(() => resetMountBridgeForTests())

  it('answers null and asks the page nothing until the new screen is drawn', async () => {
    const post = vi.fn()
    const win = { postMessage: post } as unknown as Window
    useStore.setState({ mountFrames: { f1: emptyMountState('https://x.test') } })
    installMountBridge()
    registerMountWindow('f1', win)
    const data = { protocol: MOUNT_PROTOCOL, type: 'mount:ready', capabilities: ['setScreen'] }
    window.dispatchEvent(new MessageEvent('message', { data, source: win }))
    switchMountScreen('f1', win, 'Speed', () => {})
    post.mockClear()
    /* a short timeout: a capture that was wrongly posted goes unanswered here */
    await expect(requestMountSnapshot('f1', 1, 50)).resolves.toBeNull()
    expect(post).not.toHaveBeenCalled()
  })
})

describe('RC-715 what a late picture is uploaded as', () => {
  const OLD = '/api/mounts/apps/demo/main/?screen=Old'
  const NEW = '/api/mounts/apps/demo/main/?screen=New'
  const marker = (url: string) => `<meta name="doop-extension-mount" content="${url}">`
  let posted: Record<string, unknown>[] = []
  let build = 'b1'
  const win = { postMessage: (m: Record<string, unknown>) => void posted.push(m) } as unknown as Window
  const upload = vi.spyOn(api, 'keepMountShot')

  const show = (url: string, buildId: string) => {
    build = buildId
    useStore.setState({ canvas: { frames: [{ id: 's', html: marker(url), width: 411, height: 826 }] } as never })
    useStore.getState().setMountFrame('s', { ...emptyMountState(url), ready: true })
  }
  const ask = () => {
    posted = []
    captureMountSnapshot('s')
    return posted.find((x) => x.type === 'host:captureSnapshot')!
  }
  const answer = async (asked: Record<string, unknown>) => {
    applyMountMessage('s', {
      type: 'mount:snapshot',
      reqId: asked.reqId as string,
      png: btoa('P'),
      width: 411,
      height: 826,
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  beforeEach(() => {
    resetMountBridgeForTests()
    resetMountKeepAliveForTests()
    URL.createObjectURL = vi.fn(() => 'blob:snap')
    URL.revokeObjectURL = vi.fn()
    upload.mockReset().mockResolvedValue({ ok: true })
    vi.stubGlobal('window', { devicePixelRatio: 1 })
    vi.stubGlobal('document', { querySelector: () => ({ dataset: { mountShotBuild: build } }) })
    /* no PNG decoder outside a browser: a picture already at frame size is uploaded as it is */
    vi.stubGlobal('createImageBitmap', async () => ({ width: 411, height: 826, close: () => {} }))
    registerMountWindow('s', win)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('uploads a picture of an unchanged page under its own screen and build', async () => {
    show(OLD, 'b1')
    await answer(ask())
    expect(upload.mock.calls.map((c) => c.slice(0, 3))).toEqual([['s', OLD, 'b1']])
  })

  it('does not upload the old screen as the new one', async () => {
    show(OLD, 'b3')
    const asked = ask()
    show(NEW, 'b4')
    await answer(asked)
    expect(upload).not.toHaveBeenCalled()
  })

  it('does not upload the old build as the new one', async () => {
    show(OLD, 'b5')
    const asked = ask()
    build = 'b6'
    useStore.getState().patchMountFrame('s', { buildId: 'b6' })
    await answer(asked)
    expect(upload).not.toHaveBeenCalled()
  })

  it('does not upload a page that the frame no longer names', async () => {
    show(OLD, 'b7')
    useStore.setState({ canvas: { frames: [{ id: 's', html: marker(NEW) }] } as never })
    await answer(ask())
    expect(upload).not.toHaveBeenCalled()
  })

  it('does not upload a picture whose page build nothing has read', async () => {
    show(OLD, 'b8')
    vi.stubGlobal('document', { querySelector: () => null })
    await answer(ask())
    expect(upload).not.toHaveBeenCalled()
  })
})

it('drops an in-session picture when only the frame dimensions change', () => {
  const previous = useStore.getState()
  try {
    const frame = {
      id: 'sized',
      canvasId: 'c',
      name: 'Sized',
      x: 0,
      y: 0,
      width: 390,
      height: 844,
      html: '',
      createdAt: 0,
      updatedAt: 0,
      updatedBy: 'u',
    }
    useStore.setState({ canvas: { id: 'c', name: 'Canvas', frames: [frame], createdAt: 0, updatedAt: 0 } })
    setMountSnapshot('sized', 'saved.png')
    expect(getMountSnapshotUrl('sized')).toBe('saved.png')
    useStore.setState({ canvas: { ...useStore.getState().canvas!, frames: [{ ...frame, width: 500 }] } })
    expect(getMountSnapshotUrl('sized')).toBe('saved.png')
    expect(mountPictureOutdated('sized')).toBe(true)
  } finally {
    useStore.setState(previous)
  }
})
