// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MountedScreenPicker } from '../src/components/MountedScreenPicker'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { api } from '../src/lib/api'
import { MOUNT_SCREEN_PRESETS, loadMountedApps, mountedScreenFrameInput } from '../src/lib/mountedScreens'
import { detectMountUrl } from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import type { Frame } from '../shared/types'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const INDEX = [
  { app: 'shop', branch: 'design-cart', updatedAt: '2026-12-15T01:00:00Z', screens: ['Cart', 'ShortDrama'] },
  { app: 'shop', branch: 'main' },
]

function json(status: number, body: unknown) {
  return Promise.resolve(
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  )
}

describe('loadMountedApps', () => {
  it('reads /api/mounts/apps/index.json into entries', async () => {
    const fetchImpl = vi.fn(() => json(200, INDEX))
    const state = await loadMountedApps(fetchImpl as unknown as typeof fetch)
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/mounts/apps/index.json',
      expect.objectContaining({ cache: 'no-store' }),
    )
    expect(state).toMatchObject({ status: 'ok' })
    expect(state.status === 'ok' && state.apps.map((a) => `${a.app}/${a.branch}`)).toEqual([
      'shop/design-cart',
      'shop/main',
    ])
  })

  it.each([
    ['an empty index', () => json(200, []), 'empty'],
    ['mounts not configured', () => json(404, { error: 'mounts not configured' }), 'unconfigured'],
    ['an index the host has not published', () => json(404, { error: 'not found' }), 'error'],
    ['a 502', () => json(502, { error: 'mount upstream unavailable' }), 'error'],
    ['a body that is not JSON', () => json(200, 'oops'), 'error'],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch')), 'error'],
  ])('maps %s to %s', async (_label, answer, status) => {
    const state = await loadMountedApps((() => answer()) as unknown as typeof fetch)
    expect(state.status).toBe(status)
    if (state.status === 'error') expect(state.message.length).toBeGreaterThan(10)
  })
})

describe('mountedScreenFrameInput', () => {
  const app = {
    app: 'shop',
    branch: 'design-cart',
    mountUrl: '/api/mounts/apps/shop/design-cart/',
    updatedAt: null,
    screens: [],
  }

  it('builds a mobile 390x844 frame whose html the canvas detects as a mount', () => {
    const input = mountedScreenFrameInput(app, {})
    expect(input).toMatchObject({ name: 'shop / design-cart', width: 390, height: 844 })
    expect(detectMountUrl(input.html)).toBe('/api/mounts/apps/shop/design-cart/')
  })

  it('carries the screen into the url and the name, and a preset into the size', () => {
    const phone = MOUNT_SCREEN_PRESETS.find((p) => p.id === 'android')!
    const input = mountedScreenFrameInput(app, { screen: ' Cart ', preset: phone })
    expect(input).toMatchObject({ name: 'shop / design-cart · Cart', width: phone.width, height: phone.height })
    expect(detectMountUrl(input.html)).toBe('/api/mounts/apps/shop/design-cart/?screen=Cart')
  })
})

describe('MountedScreenPicker', () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()
  let fetchMock: ReturnType<typeof vi.fn>
  const created: Frame = {
    id: 'new1',
    canvasId: 'c1',
    name: 'x',
    html: '',
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'me',
  }

  beforeEach(() => {
    onClose.mockReset()
    fetchMock = vi.fn(() => json(200, INDEX))
    vi.stubGlobal('fetch', fetchMock)
    useStore.setState({ canvas: { id: 'c1', frames: [] } as never, selectedId: null, activePageId: null })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const q = (sel: string) => document.body.querySelector<HTMLElement>(sel)
  const qa = (sel: string) => [...document.body.querySelectorAll<HTMLElement>(sel)]

  async function open() {
    await act(async () => {
      root.render(
        <TooltipProvider>
          <MountedScreenPicker onClose={onClose} />
        </TooltipProvider>,
      )
    })
    await act(async () => {})
  }

  it('lists each published app / branch with when it was updated', async () => {
    await open()
    expect(fetchMock).toHaveBeenCalledWith('/api/mounts/apps/index.json', expect.anything())
    const rows = qa('[data-testid="mounted-app-row"]')
    expect(rows.map((r) => r.querySelector('[data-testid="mounted-app-name"]')!.textContent)).toEqual([
      'shop / design-cart',
      'shop / main',
    ])
    expect(rows[0]!.querySelector('time')!.getAttribute('datetime')).toBe('2026-12-15T01:00:00Z')
  })

  it('lists the screens each branch registers, and none for a branch that does not say (CHE-13350)', async () => {
    await open()
    const rows = qa('[data-testid="mounted-app-row"]')
    expect([...rows[0]!.querySelectorAll('[data-testid="mounted-screen-chip"]')].map((c) => c.textContent)).toEqual([
      'Cart',
      'ShortDrama',
    ])
    expect(rows[1]!.querySelectorAll('[data-testid="mounted-screen-chip"]')).toHaveLength(0)
  })

  it('inserts that screen of that branch when a screen is clicked', async () => {
    const create = vi.spyOn(api, 'createFrame').mockResolvedValue(created)
    await open()
    await act(async () => {
      qa('[data-testid="mounted-screen-chip"]')[1]!.click()
    })
    expect(create).toHaveBeenCalledTimes(1)
    const sent = create.mock.calls[0]![1]
    expect(sent).toMatchObject({ name: 'shop / design-cart · ShortDrama', width: 390, height: 844 })
    expect(detectMountUrl(sent.html!)).toBe('/api/mounts/apps/shop/design-cart/?screen=ShortDrama')
    expect(onClose).toHaveBeenCalled()
  })

  it('inserts the clicked branch as a 390x844 mount frame on the canvas, selects it and closes', async () => {
    const create = vi.spyOn(api, 'createFrame').mockResolvedValue(created)
    await open()
    await act(async () => {
      qa('[data-testid="mounted-app-insert"]')[0]!.click()
    })
    expect(create).toHaveBeenCalledTimes(1)
    const [canvasId, input] = create.mock.calls[0]!
    expect(canvasId).toBe('c1')
    expect(input).toMatchObject({ name: 'shop / design-cart', width: 390, height: 844 })
    expect(detectMountUrl(input.html!)).toBe('/api/mounts/apps/shop/design-cart/')
    expect(useStore.getState().selectedId).toBe('new1')
    expect(useStore.getState().canvas?.frames.map((f) => f.id)).toContain('new1')
    expect(onClose).toHaveBeenCalled()
  })

  it('uses the screen the designer typed and the size preset they picked', async () => {
    const create = vi.spyOn(api, 'createFrame').mockResolvedValue(created)
    await open()
    const input = q('[data-testid="mounted-screen-input"]') as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(input, 'Cart Page')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      q('[data-testid="mounted-preset-android"]')!.click()
    })
    await act(async () => {
      qa('[data-testid="mounted-app-insert"]')[1]!.click()
    })
    const sent = create.mock.calls[0]![1]
    expect(detectMountUrl(sent.html!)).toBe('/api/mounts/apps/shop/main/?screen=Cart%20Page')
    expect(sent).toMatchObject({ width: 412, height: 915 })
  })

  it('shows what to do when nothing is published', async () => {
    fetchMock.mockImplementation(() => json(200, []))
    await open()
    expect(q('[data-testid="mounted-apps-empty"]')!.textContent).toMatch(/nothing is published/i)
    expect(qa('[data-testid="mounted-app-row"]')).toHaveLength(0)
  })

  it('says mounts are not configured when the server has no mount host', async () => {
    fetchMock.mockImplementation(() => json(404, { error: 'mounts not configured' }))
    await open()
    expect(q('[data-testid="mounted-apps-unconfigured"]')!.textContent).toMatch(/not set up/i)
  })

  it('shows an error with Retry when the mount host fails, and Retry loads again', async () => {
    fetchMock.mockImplementationOnce(() => json(502, { error: 'mount upstream unavailable' }))
    await open()
    expect(q('[data-testid="mounted-apps-error"]')!.textContent).toMatch(/502|unavailable/i)
    await act(async () => {
      q('[data-testid="mounted-apps-retry"]')!.click()
    })
    await act(async () => {})
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(qa('[data-testid="mounted-app-row"]')).toHaveLength(2)
  })

  it('keeps the picker open and tells the designer when the frame cannot be created', async () => {
    vi.spyOn(api, 'createFrame').mockRejectedValue(new Error('locked'))
    await open()
    await act(async () => {
      qa('[data-testid="mounted-app-insert"]')[0]!.click()
    })
    expect(onClose).not.toHaveBeenCalled()
    expect(q('[data-testid="mounted-insert-error"]')!.textContent).toMatch(/couldn.t insert/i)
  })
})
