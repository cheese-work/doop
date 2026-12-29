// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fetchBuildId, mountMetaUrl, withBuildId } from '../src/lib/mountBuild'
import {
  applyMountMessage,
  emptyMountState,
  installMountBridge,
  MOUNT_PROTOCOL,
  type MountNode,
} from '../src/lib/neutralMountBridge'
import { mountCommentHit } from '../src/lib/mountComment'
import { dropParkedMountPages, mountBuildsRead, mountPageKey, parkMountPage } from '../src/lib/mountPagePool'

vi.mock('../src/lib/api', () => ({ api: { updateFrame: vi.fn(async () => ({})) } }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { NeutralMountFrame, MOUNT_BUILD_POLL_MS } = await import('../src/components/NeutralMountFrame')
const { MountControlBar } = await import('../src/components/MountControlBar')
const { useStore } = await import('../src/lib/store')

const APP_URL = 'https://doop.test/api/mounts/apps/demo/main/index.html'

describe('CHE-12866 mount build helpers', () => {
  it('finds meta.json only for hosted app mounts', () => {
    expect(mountMetaUrl(APP_URL)).toBe('https://doop.test/api/mounts/apps/demo/main/meta.json')
    expect(mountMetaUrl('/api/mounts/apps/demo/feat%2Fx/')).toBe('/api/mounts/apps/demo/feat%2Fx/meta.json')
    expect(mountMetaUrl('https://x.test/m')).toBeNull()
    expect(mountMetaUrl('https://doop.test/api/mounts/other/demo/main/')).toBeNull()
  })

  it('sets ?v=<buildId> and keeps the rest of the URL', () => {
    expect(withBuildId(`${APP_URL}?theme=dark#top`, 'b2')).toBe(`${APP_URL}?theme=dark&v=b2#top`)
    expect(withBuildId(`${APP_URL}?v=b1`, 'b2')).toBe(`${APP_URL}?v=b2`)
    expect(withBuildId('/api/mounts/apps/demo/main/', 'b2')).toBe('/api/mounts/apps/demo/main/?v=b2')
    expect(withBuildId(APP_URL, null)).toBe(APP_URL)
  })

  it('reads buildId as a string or number, and null for anything unreadable', async () => {
    const ok = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }))
    expect(await fetchBuildId('/m', ok({ buildId: 'abc' }) as unknown as typeof fetch)).toBe('abc')
    expect(await fetchBuildId('/m', ok({ buildId: 42 }) as unknown as typeof fetch)).toBe('42')
    expect(await fetchBuildId('/m', ok({}) as unknown as typeof fetch)).toBeNull()
    expect(await fetchBuildId('/m', ok({ buildId: 'x' }, 404) as unknown as typeof fetch)).toBeNull()
    expect(
      await fetchBuildId('/m', vi.fn(async () => Promise.reject(new Error('off'))) as unknown as typeof fetch),
    ).toBeNull()
  })
})

describe('RC-447 kept pages stay with their build', () => {
  it('an old and a new build do not share a page; one build shares it between screens', () => {
    const old = mountPageKey(`${APP_URL}?screen=Home&v=old`)
    expect(mountPageKey(`${APP_URL}?screen=Speed&v=new`)).not.toBe(old)
    expect(mountPageKey(`${APP_URL}?screen=Speed`)).not.toBe(old)
    expect(mountPageKey(`${APP_URL}?screen=Speed&v=old`)).toBe(old)
  })
})

describe('CHE-12866 mount auto-refresh on a new build', () => {
  let root: Root
  let container: HTMLDivElement
  let buildId: string
  const iframe = () => container.querySelector<HTMLIFrameElement>('iframe[data-testid="neutral-extension-mount"]')!

  beforeEach(() => {
    vi.useFakeTimers()
    buildId = 'b1'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).endsWith('/meta.json')
          ? new Response(JSON.stringify({ buildId }), { status: 200 })
          : new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      ),
    )
    useStore.getState().setCanvas({
      id: 'c1',
      name: 'c',
      frames: [{ id: 'f1', canvasId: 'c1', name: 'm', html: '', x: 0, y: 0, width: 320, height: 480 }],
    } as never)
    useStore.setState({ mountFrames: { f1: emptyMountState(APP_URL) } })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    dropParkedMountPages()
    mountBuildsRead.clear()
    delete (Element.prototype as { moveBefore?: unknown }).moveBefore
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const mount = async () => {
    await act(async () =>
      root.render(<NeutralMountFrame frameId="f1" url={APP_URL} title="Compose" width={320} height={480} />),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  it('keeps the first load as it is, then reloads with ?v=<buildId> once the build advances, keeping the selection', async () => {
    useStore.getState().patchMountFrame('f1', { selectedId: 'node-7' })
    await mount()
    expect(iframe().getAttribute('src')).toBe(APP_URL)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS)
    })
    expect(iframe().getAttribute('src')).toBe(APP_URL)

    buildId = 'b2'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS)
    })
    expect(iframe().getAttribute('src')).toBe(`${APP_URL}?v=b2`)
    expect(useStore.getState().mountFrames.f1?.buildId).toBe('b2')
    expect(useStore.getState().mountFrames.f1?.selectedId).toBe('node-7')
  })

  /* a page another frame let go, kept for reuse (RC-447). happy-dom has no `moveBefore`: appending stands in for it */
  const keepPage = () => {
    ;(Element.prototype as { moveBefore?: unknown }).moveBefore = function (this: Element, node: Node) {
      this.appendChild(node)
    }
    const el = document.createElement('iframe')
    el.setAttribute('src', `${APP_URL}?screen=Home`)
    el.dataset.mountBuild = 'b1'
    document.body.append(el)
    const release = vi.fn()
    expect(parkMountPage(el, release)).toBe(true)
    return { el, release }
  }

  const homePage = async (screen: string) => {
    await act(async () =>
      root.render(
        <NeutralMountFrame frameId="f1" url={`${APP_URL}?screen=${screen}`} title="m" width={320} height={480} />,
      ),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    return iframe()
  }
  /* the page says it can switch screens, then its frame lets it go */
  const letGo = async (el: HTMLIFrameElement) => {
    installMountBridge()
    const data = { protocol: MOUNT_PROTOCOL, type: 'mount:ready', capabilities: ['setScreen'] }
    await act(async () => void window.dispatchEvent(new MessageEvent('message', { data, source: el.contentWindow })))
    await act(async () => root.render(null))
  }
  const movable = () => {
    /* happy-dom 21 loads no iframe page unless told to, so an iframe has no window: each gets a stand-in */
    const windows = new WeakMap<object, Window>()
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockImplementation(function (this: object) {
      if (!windows.has(this)) windows.set(this, { postMessage: vi.fn() } as unknown as Window)
      return windows.get(this)!
    })
    ;(Element.prototype as { moveBefore?: unknown }).moveBefore = function (this: Element, node: Node) {
      this.appendChild(node)
    }
  }

  it('never reuses a page booted before any build was read: nothing says which build it runs', async () => {
    movable()
    const meta = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(() => {}))
    const booted = await homePage('Home')
    await letGo(booted)
    vi.mocked(fetch).mockImplementation(meta)
    buildId = 'b2' // published while the page was out of sight
    expect(await homePage('Speed')).not.toBe(booted)
  })

  it('never reuses a page whose first build read answered after it booted: it may run the build before', async () => {
    movable()
    let answer = (_: Response) => {}
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)))
    const booted = await homePage('Home') // booted on b1, its read still in flight
    await act(async () => answer(new Response(JSON.stringify({ buildId: 'b2' }), { status: 200 })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(mountBuildsRead.size).toBe(1) // the read landed while the page was live
    await letGo(booted)
    expect(await homePage('Speed')).not.toBe(booted)
  })

  it('reuses a page booted after its build was read', async () => {
    movable()
    await homePage('Home')
    await act(async () => root.render(null))
    const booted = await homePage('Home')
    await letGo(booted)
    expect(await homePage('Speed')).toBe(booted)
  })

  it('releases a kept page after two seconds of idle', async () => {
    const kept = keepPage()
    await vi.advanceTimersByTimeAsync(1999)
    expect(kept.release).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(kept.release).toHaveBeenCalledWith(kept.el)
    expect(kept.el.isConnected).toBe(false)
  })

  it('a new build lets every kept page go before its idle expiry', async () => {
    await mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS - 1)
    })
    const kept = keepPage()
    expect(kept.release).not.toHaveBeenCalled()
    buildId = 'b2'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(kept.release).toHaveBeenCalledWith(kept.el)
    expect(kept.el.isConnected).toBe(false)
  })

  it('a manual Refresh lets every kept page go, when the build has not moved', async () => {
    await act(async () =>
      root.render(
        <>
          <NeutralMountFrame frameId="f1" url={APP_URL} title="Compose" width={320} height={480} />
          <MountControlBar frameId="f1" />
        </>,
      ),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const kept = keepPage()
    await act(async () => {
      container.querySelector<HTMLElement>('[data-testid="mount-refresh"]')!.click()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(kept.release).toHaveBeenCalledWith(kept.el)
  })

  it('does not crash or reload when meta.json cannot be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    )
    await mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS * 2)
    })
    expect(iframe().getAttribute('src')).toBe(APP_URL)
  })

  it('checks again when the window regains focus', async () => {
    await mount()
    buildId = 'b3'
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(iframe().getAttribute('src')).toBe(`${APP_URL}?v=b3`)
  })

  it('leaves a mount that is not a hosted app alone', async () => {
    useStore.setState({ mountFrames: { f1: emptyMountState('https://x.test/m') } })
    await act(async () =>
      root.render(<NeutralMountFrame frameId="f1" url="https://x.test/m" title="m" width={10} height={10} />),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS * 2)
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(iframe().getAttribute('src')).toBe('https://x.test/m')
  })

  it('the toolbar Refresh button reloads the iframe even when the build has not moved', async () => {
    await act(async () =>
      root.render(
        <>
          <NeutralMountFrame frameId="f1" url={APP_URL} title="Compose" width={320} height={480} />
          <MountControlBar frameId="f1" />
        </>,
      ),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    /* the iframe says it is ready once it has loaded */
    act(() => useStore.getState().patchMountFrame('f1', { ready: true }))
    const setAttr = vi.spyOn(iframe(), 'setAttribute')
    await act(async () => {
      container.querySelector<HTMLElement>('[data-testid="mount-refresh"]')!.click()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(useStore.getState().mountFrames.f1?.reloadNonce).toBe(1)
    expect(setAttr).toHaveBeenCalledWith('src', APP_URL)
    expect(useStore.getState().mountFrames.f1?.ready).toBe(false)
  })

  const tree = (line: number): MountNode[] => [
    {
      id: 'Screen.kt:10:Column#0',
      name: 'Column',
      kind: 'composable',
      sourceRef: `Screen.kt:${line}`,
      bounds: { x: 0, y: 0, width: 320, height: 480 },
      ownership: 'LOCAL',
      usedInCount: 1,
      props: {},
      children: [],
    },
  ]

  it('a new build starts its tree over: revision 1 after revision 5 is accepted, the pick stays, and the next comment uses the new line', async () => {
    useStore.getState().patchMountFrame('f1', { selectedId: 'Screen.kt:10:Column#0' })
    applyMountMessage('f1', { type: 'mount:tree', revision: 5, nodes: tree(10) })
    await mount()
    expect(mountCommentHit(useStore.getState().mountFrames.f1!.nodes, { x: 5, y: 5 }, 320, 480)?.sourceRef?.line).toBe(
      10,
    )

    buildId = 'b2'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS)
    })
    expect(useStore.getState().mountFrames.f1).toMatchObject({
      revision: -1,
      nodes: [],
      selectedId: 'Screen.kt:10:Column#0',
    })

    /* the reloaded page counts its trees from 1 again */
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: tree(42) })
    const st = useStore.getState().mountFrames.f1!
    expect(st.revision).toBe(1)
    expect(st.selectedId).toBe('Screen.kt:10:Column#0')
    expect(mountCommentHit(st.nodes, { x: 5, y: 5 }, 320, 480)?.sourceRef?.line).toBe(42)
  })

  it('the manual Refresh starts the tree over too, when the build has not moved', async () => {
    useStore.getState().setCanvas({
      id: 'c1',
      name: 'c',
      frames: [{ id: 'f1', canvasId: 'c1', name: 'm', html: '', x: 0, y: 0, width: 320, height: 480 }],
    } as never)
    applyMountMessage('f1', { type: 'mount:tree', revision: 7, nodes: tree(10) })
    await act(async () =>
      root.render(
        <>
          <NeutralMountFrame frameId="f1" url={APP_URL} title="Compose" width={320} height={480} />
          <MountControlBar frameId="f1" />
        </>,
      ),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      container.querySelector<HTMLElement>('[data-testid="mount-refresh"]')!.click()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(useStore.getState().mountFrames.f1).toMatchObject({ revision: -1, nodes: [] })
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: tree(99) })
    expect(useStore.getState().mountFrames.f1?.nodes[0]?.sourceRef).toBe('Screen.kt:99')
  })

  it('a rebuild that drops or renames the selected layer leaves no stale selection box; a surviving one is matched again', async () => {
    const survivor = tree(10)[0]!
    useStore.getState().patchMountFrame('f1', { selectedId: survivor.id, selectedNode: survivor })
    applyMountMessage('f1', { type: 'mount:tree', revision: 5, nodes: [survivor] })
    await mount()
    buildId = 'b2'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS)
    })
    expect(useStore.getState().mountFrames.f1).toMatchObject({ selectedNode: null, selectedId: survivor.id })

    /* the layer was renamed away: its id is not in the new tree */
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [{ ...survivor, id: 'Screen.kt:10:Box#0' }] })
    expect(useStore.getState().mountFrames.f1).toMatchObject({ selectedNode: null, selectedId: survivor.id })

    /* the next build keeps it: the id is found again and carries the new line */
    buildId = 'b3'
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS)
    })
    applyMountMessage('f1', { type: 'mount:tree', revision: 1, nodes: [{ ...survivor, sourceRef: 'Screen.kt:77' }] })
    expect(useStore.getState().mountFrames.f1?.selectedNode?.sourceRef).toBe('Screen.kt:77')
  })
})
