// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { describeMount, mountDocumentIsError, probePreview } from '../src/lib/mountBuild'
import { emptyMountState } from '../src/lib/neutralMountBridge'

vi.mock('../src/lib/api', () => ({ api: { updateFrame: vi.fn(async () => ({})) } }))
vi.mock('../src/lib/auth', () => ({ authClient: { getSession: vi.fn(async () => ({ data: null })) } }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { NeutralMountFrame, MOUNT_BUILD_POLL_MS } = await import('../src/components/NeutralMountFrame')
const { useStore } = await import('../src/lib/store')
const { mountMissing } = await import('../src/lib/mountKeepAlive')

const URL_ = '/api/mounts/apps/demo-app/design-daily/?screen=DailyCheckin'

const res = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status })

describe('probePreview (CHE-13350)', () => {
  const f = (r: () => Promise<Response>) => vi.fn(r) as unknown as typeof fetch
  const page = (status: number, type: string) => new Response('x', { status, headers: { 'Content-Type': type } })
  it('is serves for a 2xx page, missing for a 404/410 of any type or a JSON/plain-text body, unknown otherwise', async () => {
    expect(
      await probePreview(
        '/m',
        f(async () => page(200, 'text/html; charset=utf-8')),
      ),
    ).toBe('serves')
    expect(
      await probePreview(
        '/m',
        f(async () => page(200, 'application/json')),
      ),
    ).toBe('missing')
    expect(
      await probePreview(
        '/m',
        f(async () => page(404, 'application/json')),
      ),
    ).toBe('missing')
    expect(
      await probePreview(
        '/m',
        f(async () => page(404, 'text/html')),
      ),
    ).toBe('missing')
    expect(
      await probePreview(
        '/m',
        f(async () => page(410, 'text/html')),
      ),
    ).toBe('missing')
    expect(
      await probePreview(
        '/m',
        f(async () => page(502, 'text/html')),
      ),
    ).toBe('unknown')
    expect(
      await probePreview(
        '/m',
        f(async () => Promise.reject(new Error('offline'))),
      ),
    ).toBe('unknown')
  })
})

describe('probePreview on a refused request (RC-445)', () => {
  it('is auth for a 401 or 403, never missing', async () => {
    for (const status of [401, 403]) {
      const f = vi.fn(async () => res(status, { error: 'unauthorized' })) as unknown as typeof fetch
      expect(await probePreview('/m', f)).toBe('auth')
    }
  })
})

describe('describeMount', () => {
  it('names <app>/<branch> of a hosted app mount, decoded, and falls back to the path', () => {
    expect(describeMount(URL_)).toBe('demo-app/design-daily')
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
  /** what the preview URL itself answers; meta.json is separate */
  let preview: { status: number; type: string }
  let metaStatus: number
  const iframe = () =>
    container.querySelector('iframe[data-testid="neutral-extension-mount"]') as HTMLIFrameElement | null
  const card = () => container.querySelector('[data-testid="mount-not-published"]')
  const errorDoc = { contentType: 'application/json', body: { textContent: '{"error":"not_found"}' } }
  const htmlDoc = { contentType: 'text/html', body: { textContent: '' } }
  const jsonPreview = { status: 200, type: 'application/json' }
  const load = async (doc: object) => {
    const el = iframe()!
    Object.defineProperty(el, 'contentDocument', { value: doc, configurable: true })
    await act(async () => {
      el.dispatchEvent(new Event('load'))
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    preview = { status: 200, type: 'text/html' }
    metaStatus = 404
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('/meta.json')
          ? res(metaStatus, metaStatus === 200 ? { buildId: 'b1' } : { error: 'not_found' })
          : new Response('x', { status: preview.status, headers: { 'Content-Type': preview.type } }),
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

  it('shows an actionable card, not raw JSON, when the preview itself answers with an error document', async () => {
    metaStatus = 200
    await mount()
    expect(iframe()).not.toBeNull()
    preview = jsonPreview
    await load(errorDoc)
    expect(card()).not.toBeNull()
    expect(card()!.textContent).toContain('Preview not published yet for demo-app/design-daily')
    expect(card()!.textContent).toMatch(/check the CI build|choose another published screen/i)
    expect(iframe()).toBeNull()
    expect(container.textContent).not.toContain('not_found')
  })

  it('shows the card for a preview that answers 404 text/html even though meta.json is 200 and the iframe loaded HTML', async () => {
    metaStatus = 200
    preview = { status: 404, type: 'text/html' }
    await mount()
    expect(card()).not.toBeNull()
    expect(iframe()).toBeNull()
    expect(card()!.textContent).toContain('Preview not published yet for demo-app/design-daily')
  })

  it('shows the card for a preview that answers a JSON error with status 200 before the iframe ever loads', async () => {
    preview = { status: 200, type: 'application/json' }
    await mount()
    expect(card()).not.toBeNull()
  })

  it('restores a 404 text/html preview at the same URL once it answers a page', async () => {
    preview = { status: 404, type: 'text/html' }
    await mount()
    expect(card()).not.toBeNull()
    preview = { status: 200, type: 'text/html' }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS)
    })
    expect(card()).toBeNull()
    expect(iframe()!.getAttribute('src')).toBe(URL_)
  })

  it('keeps a working HTML-only preview whose meta.json is 404 (legacy mounts have no metadata)', async () => {
    await mount()
    await load(htmlDoc)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS * 2)
    })
    expect(card()).toBeNull()
    expect(iframe()).not.toBeNull()
  })

  it('swaps the card for the live frame at the same URL once the preview answers a page again', async () => {
    metaStatus = 200
    await mount()
    preview = jsonPreview
    await load(errorDoc)
    expect(card()).not.toBeNull()
    preview = { status: 200, type: 'text/html' }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS)
    })
    expect(card()).toBeNull()
    expect(iframe()!.getAttribute('src')).toBe(URL_)
  })

  it('keeps the card while the preview still answers an error', async () => {
    await mount()
    preview = jsonPreview
    await load(errorDoc)
    preview = { status: 404, type: 'application/json' }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOUNT_BUILD_POLL_MS * 2)
    })
    expect(card()).not.toBeNull()
    expect(iframe()).toBeNull()
  })

  it('tries the frame again on a manual refresh', async () => {
    await mount()
    preview = jsonPreview
    await load(errorDoc)
    preview = { status: 200, type: 'text/html' } // republished, but the poll has not run yet
    expect(card()).not.toBeNull()
    await act(async () => {
      useStore.getState().patchMountFrame('f1', { reloadNonce: 1 })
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

  it('asks a signed-out viewer to sign in on a 401, not "not published" (RC-445)', async () => {
    preview = { status: 401, type: 'application/json' }
    await mount()
    expect(card()!.textContent).toContain('Sign in to see this preview')
    expect(card()!.textContent).not.toContain('not published')
    expect(iframe()).toBeNull()
    expect(mountMissing('f1')).toBe('signin')
    await act(async () => card()!.querySelector('button')!.click())
    expect(useStore.getState().signInRequired).toBe(true)
  })

  it('says the preview did not load, not "not published", for a 502 error document (RC-445)', async () => {
    await mount()
    preview = { status: 502, type: 'application/json' }
    await load(errorDoc)
    expect(card()!.textContent).toContain('Preview did not load')
    expect(card()!.textContent).not.toContain('not published')
  })
})
