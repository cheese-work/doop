// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fetchBuildId, mountMetaUrl, withBuildId } from '../src/lib/mountBuild'
import { emptyMountState } from '../src/lib/neutralMountBridge'

vi.mock('../src/lib/api', () => ({ api: { updateFrame: vi.fn(async () => ({})) } }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { NeutralMountFrame, MOUNT_BUILD_POLL_MS } = await import('../src/components/NeutralMountFrame')
const { MountControlBar } = await import('../src/components/MountControlBar')
const { useStore } = await import('../src/lib/store')

const APP_URL = 'https://doop.test/api/mounts/apps/cooper/main/index.html'

describe('CHE-12866 mount build helpers', () => {
  it('finds meta.json only for hosted app mounts', () => {
    expect(mountMetaUrl(APP_URL)).toBe('https://doop.test/api/mounts/apps/cooper/main/meta.json')
    expect(mountMetaUrl('/api/mounts/apps/cooper/feat%2Fx/')).toBe('/api/mounts/apps/cooper/feat%2Fx/meta.json')
    expect(mountMetaUrl('https://x.test/m')).toBeNull()
    expect(mountMetaUrl('https://doop.test/api/mounts/other/cooper/main/')).toBeNull()
  })

  it('sets ?v=<buildId> and keeps the rest of the URL', () => {
    expect(withBuildId(`${APP_URL}?theme=dark#top`, 'b2')).toBe(`${APP_URL}?theme=dark&v=b2#top`)
    expect(withBuildId(`${APP_URL}?v=b1`, 'b2')).toBe(`${APP_URL}?v=b2`)
    expect(withBuildId('/api/mounts/apps/cooper/main/', 'b2')).toBe('/api/mounts/apps/cooper/main/?v=b2')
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
          : new Response('', { status: 404 }),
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
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const mount = async () => {
    await act(async () =>
      root.render(<NeutralMountFrame frameId="f1" url={APP_URL} title="Cooper" width={320} height={480} />),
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
          <NeutralMountFrame frameId="f1" url={APP_URL} title="Cooper" width={320} height={480} />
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
})
