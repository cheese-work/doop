// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describeMount, mountDocumentIsError, probeMountPublished } from '../src/lib/mountBuild'
import { emptyMountState } from '../src/lib/neutralMountBridge'

vi.mock('../src/lib/api', () => ({ api: { updateFrame: vi.fn(async () => ({})) } }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { NeutralMountFrame, MOUNT_BUILD_POLL_MS } = await import('../src/components/NeutralMountFrame')
const { useStore } = await import('../src/lib/store')

const URL_ = '/api/mounts/apps/cooper-sandbox/design-daily-checkin/?screen=DailyCheckin'

const res = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status })

describe('probeMountPublished (CHE-13350)', () => {
  it('is published on 200, missing on 404/410, unknown for anything else', async () => {
    const f = (r: () => Promise<Response>) => vi.fn(r) as unknown as typeof fetch
    expect(
      await probeMountPublished(
        '/m',
        f(async () => res(200)),
      ),
    ).toBe('published')
    expect(
      await probeMountPublished(
        '/m',
        f(async () => res(404, { error: 'not_found' })),
      ),
    ).toBe('missing')
    expect(
      await probeMountPublished(
        '/m',
        f(async () => res(410)),
      ),
    ).toBe('missing')
    expect(
      await probeMountPublished(
        '/m',
        f(async () => res(502)),
      ),
    ).toBe('unknown')
    expect(
      await probeMountPublished(
        '/m',
        f(async () => Promise.reject(new Error('offline'))),
      ),
    ).toBe('unknown')
  })
})

describe('describeMount', () => {
  it('names <app>/<branch> of a hosted app mount, decoded, and falls back to the path', () => {
    expect(describeMount(URL_)).toBe('cooper-sandbox/design-daily-checkin')
    expect(describeMount('/api/mounts/apps/demo/feat%2Fx/')).toBe('demo/feat/x')
    expect(describeMount('/api/mounts/shop/?screen=Cart')).toBe('/api/mounts/shop/')
  })
})

describe('mountDocumentIsError', () => {
  const doc = (contentType: string, body: string) =>
    ({ contentType, body: { textContent: body } }) as unknown as Document
  it('flags a JSON or plain-text document as an error, never an HTML page', () => {
    expect(mountDocumentIsError(doc('application/json', '{"error":"not_found"}'))).toBe(true)
    expect(mountDocumentIsError(doc('text/plain', 'Not Found'))).toBe(true)
    expect(mountDocumentIsError(doc('text/html', '<p>hi</p>'))).toBe(false)
    expect(mountDocumentIsError(null)).toBe(false)
  })
})

describe('NeutralMountFrame on a mount that is not published (CHE-13350)', () => {
  let root: Root
  let container: HTMLDivElement
  let metaStatus: number
  const iframe = () => container.querySelector('iframe[data-testid="neutral-extension-mount"]')
  const card = () => container.querySelector('[data-testid="mount-not-published"]')

  beforeEach(() => {
    vi.useFakeTimers()
    metaStatus = 404
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).endsWith('/meta.json')
          ? res(metaStatus, metaStatus === 200 ? { buildId: 'b1' } : { error: 'not_found' })
          : res(404),
      ),
    )
    useStore.getState().setCanvas({
      id: 'c1',
      name: 'c',
      frames: [{ id: 'f1', canvasId: 'c1', name: 'm', html: '', x: 0, y: 0, width: 320, height: 480 }],
    } as never)
    useStore.setState({ mountFrames: { f1: emptyMountState(URL_) } })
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
      root.render(<NeutralMountFrame frameId="f1" url={URL_} title="Daily" width={320} height={480} />),
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }

  it('shows an actionable card, not the iframe with raw JSON, when the build is not published', async () => {
    await mount()
    expect(card()).not.toBeNull()
    expect(card()!.textContent).toContain('Preview not published yet for cooper-sandbox/design-daily-checkin')
    expect(card()!.textContent).toMatch(/check the CI build|choose another published screen/i)
    expect(iframe()).toBeNull()
    expect(container.textContent).not.toContain('not_found')
  })

  it('swaps the card for the live frame once the build is published', async () => {
    await mount()
    metaStatus = 200
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS)
    })
    expect(card()).toBeNull()
    expect(iframe()).not.toBeNull()
  })

  it('keeps the iframe when the host cannot be asked (offline is not "unpublished")', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    )
    await mount()
    expect(card()).toBeNull()
    expect(iframe()).not.toBeNull()
  })

  it('shows the card when the loaded frame turns out to be a JSON error document', async () => {
    metaStatus = 200
    await mount()
    const el = iframe() as HTMLIFrameElement
    Object.defineProperty(el, 'contentDocument', {
      value: { contentType: 'application/json', body: { textContent: '{"error":"not_found"}' } },
    })
    await act(async () => {
      el.dispatchEvent(new Event('load'))
    })
    expect(card()).not.toBeNull()
    expect(iframe()).toBeNull()
  })
})
