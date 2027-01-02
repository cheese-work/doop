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

/** the host: the index, and no `meta.json` for any build */
const index = (url: string) => (url.endsWith('index.json') ? json(200, INDEX) : json(404, {}))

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
    fetchMock = vi.fn(index)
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

  const click = async (el: Element | null | undefined) => {
    await act(async () => {
      ;(el as HTMLElement).click()
    })
  }
  const insertButton = () => qa('[data-testid="mounted-app-insert"]')[0]!
  const chips = () => qa('[data-testid="mounted-screen-chip"]')
  /** every create answers a frame of its own, as the server does */
  const createEach = () => {
    let n = 0
    return vi.spyOn(api, 'createFrame').mockImplementation((_canvas, input) => {
      n += 1
      return Promise.resolve({ ...created, ...input, id: `new${n}` } as Frame)
    })
  }

  it('inserts the screens that were chosen, in build order, and selects them', async () => {
    const create = createEach()
    await open()
    await click(chips()[1])
    await click(chips()[0])
    expect(create).not.toHaveBeenCalled()
    expect(insertButton().textContent).toBe('Insert 2 screens')
    await click(insertButton())
    expect(create.mock.calls.map((c) => c[1].name)).toEqual([
      'shop / design-cart · Cart',
      'shop / design-cart · ShortDrama',
    ])
    expect(detectMountUrl(create.mock.calls[1]![1].html!)).toBe('/api/mounts/apps/shop/design-cart/?screen=ShortDrama')
    const [a, b] = create.mock.calls.map((c) => c[1])
    expect(b!.x).toBeGreaterThan(a!.x! + a!.width!)
    expect([...useStore.getState().selectedIds]).toEqual(['new1', 'new2'])
    expect(onClose).toHaveBeenCalled()
  })

  it('chooses every screen at once, and clears them again', async () => {
    createEach()
    await open()
    const all = () => q('[data-testid="mounted-choose-all"]')
    await click(all())
    expect(chips().map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'true'])
    await click(all())
    expect(chips().map((c) => c.getAttribute('aria-pressed'))).toEqual(['false', 'false'])
    expect(insertButton().textContent).toBe('Insert')
  })

  it('reads the screen names from the build when the index leaves them out', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.endsWith('/main/meta.json') ? json(200, { screens: ['Home'], sha: 'abc1234def' }) : index(url),
    )
    await open()
    const row = qa('[data-testid="mounted-app-row"]')[1]!
    expect(row.querySelector('[data-testid="mounted-screen-chip"]')!.textContent).toBe('Home')
    expect(row.textContent).toContain('abc1234')
  })

  it('offers only the default screen for a build with an empty screen list', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.endsWith('index.json')
        ? json(200, [{ app: 'shop', branch: 'main', screens: [] }])
        : json(200, { screens: [] }),
    )
    const create = createEach()
    await open()
    expect(chips()).toHaveLength(0)
    expect(q('[data-testid="mounted-choose-all"]')).toBeNull()
    await click(insertButton())
    expect(detectMountUrl(create.mock.calls[0]![1].html!)).toBe('/api/mounts/apps/shop/main/')
  })

  it('keeps only the screens that did not land chosen, so a retry adds none twice', async () => {
    vi.spyOn(api, 'createFrame').mockResolvedValueOnce(created).mockRejectedValue(new Error('locked'))
    await open()
    await click(q('[data-testid="mounted-choose-all"]'))
    await click(insertButton())
    expect(onClose).not.toHaveBeenCalled()
    expect(q('[data-testid="mounted-insert-error"]')!.textContent).toMatch(/inserted 1 of 2/i)
    expect(chips().map((c) => c.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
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
    let down = true
    fetchMock.mockImplementation((url: string) => {
      if (!down || !url.endsWith('/index.json')) return index(url)
      down = false
      return json(502, { error: 'mount upstream is down' })
    })
    await open()
    expect(q('[data-testid="mounted-apps-error"]')!.textContent).toMatch(/502|unavailable/i)
    await act(async () => {
      q('[data-testid="mounted-apps-retry"]')!.click()
    })
    await act(async () => {})
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('index.json'))).toHaveLength(2)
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

  describe('the repository of the canvas (RC-503)', () => {
    const CHOICES = {
      repo: 'tevo-studio/shop',
      branch: 'main',
      branches: [{ name: 'main', sha: 'b'.repeat(40) }],
      pulls: [{ number: 7, title: 'Cart', branch: 'design-cart', sha: 'c'.repeat(40) }],
      builderConnected: false,
    }
    /** the host with a repository connected and a sample `status.json` per branch */
    const connected = (statuses: Record<string, unknown>) => (url: string) => {
      if (url.endsWith('/github/build-choices')) return json(200, { choices: CHOICES })
      const branch = /_builds\/status\/tevo-studio-shop\/(.+)\/status\.json$/.exec(url)?.[1]
      if (branch) return statuses[branch] ? json(200, statuses[branch]) : json(404, {})
      return index(url)
    }
    const section = () => q('[data-testid="repo-build"]')!.textContent
    const state = () => q('[data-testid="build-state"]')!.textContent
    const names = () => qa('[data-testid="mounted-app-name"]').map((n) => n.textContent)

    const pick = async (label: string) => {
      await act(async () => {
        q('[data-testid="repo-build"] [role="combobox"]')!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
        )
      })
      await act(async () => {
        qa('[role="option"]')
          .find((o) => o.textContent === label)!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await act(async () => {})
    }

    it('says no builder is connected and offers the published build of the branch first', async () => {
      fetchMock.mockImplementation(connected({}))
      await open()
      expect(section()).toContain('Build from tevo-studio/shop')
      expect(state()).toContain('Not built yet')
      expect(section()).toContain('No builder is connected')
      expect(q('[data-testid="build-start"]')).toBeNull()
      expect(section()).toContain('Last published build of this branch: shop, listed first below.')
      expect(names()).toEqual(['shop / main', 'shop / design-cart'])
    })

    it('shows a picked pull request’s state, reason and commit', async () => {
      fetchMock.mockImplementation(
        connected({ 'design-cart': { state: 'failed', reason: 'No screens found.', sha: 'a'.repeat(40) } }),
      )
      await open()
      await pick('#7 Cart')
      expect(state()).toContain('Build failed · aaaaaaa')
      expect(state()).toContain('No screens found.')
      expect(state()).toContain('The branch is now at ccccccc.')
      expect(names()).toEqual(['shop / design-cart', 'shop / main'])
    })

    /** a connected builder: a POST queues a job, and `jobs` is what the next read answers */
    function builder(refusal?: string) {
      const host = { jobs: [] as object[], posted: [] as unknown[] }
      const plain = connected({})
      fetchMock.mockImplementation((url: string, init?: RequestInit) => {
        if (url.endsWith('/github/build-choices')) return json(200, { choices: { ...CHOICES, builderConnected: true } })
        if (!url.endsWith('/github/builds')) return plain(url)
        if (init?.method !== 'POST') return json(200, { jobs: host.jobs })
        host.posted.push(JSON.parse(String(init.body)))
        if (refusal) return json(403, { error: refusal })
        const job = { branch: 'main', sha: 'b'.repeat(40), state: 'queued', updatedAt: '2026-12-25T01:00:00.000Z' }
        host.jobs = [job]
        return json(200, { job })
      })
      return host
    }
    const button = () => q('[data-testid="build-start"]') as HTMLButtonElement
    const press = () =>
      act(async () => {
        button().click()
      })

    it('asks for a build, follows the job, and reads what is published once it ends', async () => {
      const host = builder()
      await open()
      vi.useFakeTimers()
      await press()
      expect(host.posted).toEqual([{ branch: 'main' }])
      expect(state()).toContain('Waiting to build · bbbbbbb')
      expect(button().disabled).toBe(true)

      const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('apps/index.json')).length
      const before = reads()
      host.jobs = [{ ...host.jobs[0], state: 'failed', reason: 'Compile error.' }]
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      vi.useRealTimers()
      expect(state()).toContain('Build failed · bbbbbbb')
      expect(state()).toContain('Compile error.')
      expect(button().disabled).toBe(false)
      expect(reads()).toBeGreaterThan(before)
    })

    it('keeps the jobs of two branches at one commit apart', async () => {
      const host = builder()
      const theirs = { branch: 'design-cart', sha: 'b'.repeat(40), state: 'building' }
      host.jobs = [{ ...theirs, updatedAt: '2026-12-25T00:00:00.000Z' }]
      await open()
      expect(state()).toContain('Not built yet')
      await press()
      expect(state()).toContain('Waiting to build · bbbbbbb')
      await pick('#7 Cart')
      expect(state()).toContain('Building · bbbbbbb')
    })

    it('asks by number for a pull request and shows why it was not taken', async () => {
      const host = builder('a pull request from a fork is never built')
      await open()
      await pick('#7 Cart')
      await press()
      expect(host.posted).toEqual([{ pull: 7 }])
      expect(q('[data-testid="build-refused"]')!.textContent).toBe('a pull request from a fork is never built')
    })

    it('shows nothing for a canvas with no repository', async () => {
      fetchMock.mockImplementation((url: string) =>
        url.endsWith('/github/build-choices') ? json(200, { choices: null }) : index(url),
      )
      await open()
      expect(q('[data-testid="repo-build"]')).toBeNull()
      expect(qa('[data-testid="mounted-app-row"]')).toHaveLength(2)
    })
  })
})
