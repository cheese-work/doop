// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MountBranchControl } from '../src/components/MountBranchControl'
import { MountedScreenPicker } from '../src/components/MountedScreenPicker'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { api } from '../src/lib/api'
import { clearHistory, undo } from '../src/lib/history'
import { mountedScreenFrameInput } from '../src/lib/mountedScreens'
import { mountBranchLabel } from '../src/lib/mountSwitch'
import { detectMountUrl } from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import { mountSlug } from '../shared/mountApps'
import type { Frame } from '../shared/types'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const INDEX = [
  { app: 'shop', branch: 'main', meta: { sha: 'aaaaaaa1111' }, screens: ['ShopHome', 'Cart'] },
  { app: 'shop', branch: 'design', meta: { sha: 'bbbbbbb2222' }, screens: ['Home', 'Offers'] },
]
const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))

let unpublished = false
const host = (url: string) => {
  if (url.endsWith('index.json')) return json(200, INDEX)
  if (url.endsWith('meta.json')) return json(404, {})
  return json(unpublished ? 404 : 200, {})
}

const frame = (id: string, screen: string, x: number): Frame => ({
  ...mountedScreenFrameInput(
    { app: 'shop', branch: 'main', mountUrl: '/api/mounts/apps/shop/main/', updatedAt: null, screens: [] },
    { screen },
  ),
  id,
  canvasId: 'c1',
  x,
  y: 0,
  createdAt: 0,
  updatedAt: 1,
  updatedBy: 'me',
})

let container: HTMLDivElement
let root: Root
const frames = () => useStore.getState().canvas!.frames
const urls = () => frames().map((f) => detectMountUrl(f.html))

beforeEach(() => {
  unpublished = false
  clearHistory()
  vi.stubGlobal('fetch', vi.fn(host))
  useStore.setState({
    canvas: { id: 'c1', frames: [frame('f1', 'ShopHome', 0), frame('f2', 'Cart', 500)] } as never,
    selectedId: null,
    activePageId: null,
    stalePages: {},
    notice: null,
  })
  vi.spyOn(api, 'updateFrame').mockImplementation((id, patch) => {
    const current = frames().find((f) => f.id === id)!
    return Promise.resolve({ ...current, ...patch, updatedAt: current.updatedAt + 1 })
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const q = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`)
async function render(node: React.ReactNode) {
  await act(async () => root.render(<TooltipProvider>{node}</TooltipProvider>))
  await act(async () => {})
}
const click = (el: Element | null) => act(async () => (el as HTMLElement).click())
async function choose(branch: string) {
  if (q('mount-branch-trigger')?.getAttribute('aria-expanded') !== 'true') {
    await click(q('mount-branch-trigger'))
  }
  await click(q(`mount-branch-option-${branch}`))
  await act(async () => {})
}

it.each([
  ['agent/devpool/0dfb8f54bcf5', 'agent devpool'],
  ['feature/fix-1c76afb', 'feature fix'],
  ['feature-1c76afb-login', 'feature login'],
  ['fix_1C76AFB', 'fix'],
  ['1c76afb', 'Preview'],
  ['release/1.2.1', 'Bản 1.2.1'],
])('labels the published slug for %s as %s', (branch, label) => {
  expect(mountBranchLabel(mountSlug(branch))).toBe(label)
})

it('distinguishes builds with the same issue label and identifies them in Details', async () => {
  const branches = ['agent-claude-rc-437-android-gradle', 'agent-devpool-rc-437-login']
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.endsWith('index.json')
        ? json(200, [...INDEX.slice(0, 1), ...branches.map((branch) => ({ ...INDEX[1], branch }))])
        : json(404, {}),
    ),
  )
  await render(<MountBranchControl canEdit />)
  await click(q('mount-branch-trigger'))
  expect(branches.map((branch) => q(`mount-branch-option-${branch}`)?.textContent)).toEqual([
    'RC-437 (1)',
    'RC-437 (2)',
  ])
  await click(button('Details'))
  expect(container.textContent).toContain(`RC-437 (1) · ${branches[0]}`)
  expect(container.textContent).toContain(`RC-437 (2) · ${branches[1]}`)
})

it('shows the app and branch when closed, then a bold app name and the branch tabs', async () => {
  await render(<MountBranchControl canEdit />)
  const trigger = q('mount-branch-trigger')!
  expect(trigger.textContent).toBe('shop / main')
  expect(trigger.querySelector('svg')).toBeNull()
  await click(q('mount-branch-trigger'))
  expect(trigger.textContent).toBe('shop')
  expect(trigger.querySelector('strong')?.textContent).toBe('shop')
  const choices = q('mount-branch-choices')!
  expect([...choices.querySelectorAll('button')].map((option) => option.textContent)).toEqual(['main', 'design'])
  const current = choices.querySelector('[aria-current="true"]')
  expect(current?.textContent).toBe('main')
  expect(current?.querySelector('svg')).toBeNull()
})

it('qualifies the branch names when two apps share a page', async () => {
  const second = frame('f3', 'Home', 1000)
  const canvas = useStore.getState().canvas!
  const catalog = { ...second, html: second.html.replaceAll('/shop/', '/catalog/') }
  useStore.setState({ canvas: { ...canvas, frames: [...frames(), catalog] } })
  await render(<MountBranchControl canEdit />)
  const labels = [...document.querySelectorAll('[data-testid="mount-branch-trigger"]')]
  expect(labels.map((label) => label.textContent)).toEqual(['shop / main', 'catalog / main'])
})

it('shows a viewer the same, with nothing to choose', async () => {
  await render(<MountBranchControl canEdit={false} />)
  expect(q('mount-branch-label')!.textContent).toBe('shop / main')
  expect(q('mount-branch-trigger')).toBeNull()
})

it('switches the same frames in place, offers new screens, and one undo goes back', async () => {
  const create = vi.spyOn(api, 'createFrame')
  await render(<MountBranchControl canEdit />)
  await choose('design')
  expect(frames().map((f) => [f.id, f.x])).toEqual([
    ['f1', 0],
    ['f2', 500],
  ])
  expect(urls()).toEqual(['/api/mounts/apps/shop/design/?screen=Home', null])
  expect(frames()[1]!.html).toContain('Screen “Cart” is not in shop / design.')
  expect(q('mount-branch-add')!.textContent).toBe('+1 screen')
  expect(create).not.toHaveBeenCalled()
  expect(button('Undo')?.title).toContain('Lost on reload')
  expect(q('mount-branch-trigger')?.textContent).toBe('shop / design')
  expect(q('mount-branch-result')?.closest('[data-mount-branch-pill]')).toBe(
    q('mount-branch-trigger')?.closest('[data-mount-branch-pill]'),
  )
  expect(button('Dismiss')).toBeNull()
  await click(button('Undo'))
  expect(urls()).toEqual(['/api/mounts/apps/shop/main/?screen=ShopHome', '/api/mounts/apps/shop/main/?screen=Cart'])
})

it('drops the switch report when you leave the canvas and return', async () => {
  await render(<MountBranchControl canEdit />)
  await choose('design')
  expect(button('Undo')).not.toBeNull()
  const switchedCanvas = useStore.getState().canvas
  await act(async () => {
    useStore.setState({ canvas: null })
    clearHistory()
  })
  await act(async () => useStore.setState({ canvas: switchedCanvas }))
  expect(q('mount-branch-trigger')!.textContent).toContain('design')
  expect(q('mount-branch-result')).toBeNull()
})

it('says "not built" and changes nothing when the chosen branch has no build behind it', async () => {
  await render(<MountBranchControl canEdit />)
  unpublished = true
  await choose('design')
  expect(useStore.getState().notice?.text).toContain('This build isn’t ready')
  expect(api.updateFrame).not.toHaveBeenCalled()
})

it('shows an unpublished mounted branch only in Details', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => (url.endsWith('index.json') ? json(200, [INDEX[1]]) : json(404, {}))),
  )
  await render(<MountBranchControl canEdit />)
  expect(q('mount-branch-trigger')?.textContent).toBe('shop / main')
  await click(q('mount-branch-trigger'))
  expect(q('mount-branch-choices')?.textContent).not.toContain('main')
  await click(button('Details'))
  expect(container.textContent).toContain('main · This branch isn’t ready.')
})

it('says how many screens could not be saved, and undo covers the ones that were', async () => {
  vi.mocked(api.updateFrame).mockImplementationOnce((id, patch) => {
    const current = frames().find((f) => f.id === id)!
    return Promise.resolve({ ...current, ...patch, updatedAt: 2 })
  })
  vi.mocked(api.updateFrame).mockImplementationOnce(() => Promise.reject(new Error('409')))
  await render(<MountBranchControl canEdit />)
  await choose('design')
  expect(useStore.getState().notice?.text).toContain('1 of 2')
  await act(async () => {
    await undo()
  })
  expect(urls()[0]).toBe('/api/mounts/apps/shop/main/?screen=ShopHome')
})

it('offers "switch" first when another branch of an app on the page is inserted', async () => {
  const create = vi.spyOn(api, 'createFrame')
  const onClose = vi.fn()
  await render(<MountedScreenPicker onClose={onClose} />)
  await click(document.querySelectorAll('[data-testid="mounted-app-insert"]')[1]!)
  expect(create).not.toHaveBeenCalled()
  expect(q('mounted-switch')?.title).toContain('This page already shows shop / main')
  await click(q('mounted-switch'))
  await act(async () => {})
  expect(create).not.toHaveBeenCalled()
  expect(urls()[0]).toBe('/api/mounts/apps/shop/design/?screen=Home')
  expect(onClose).toHaveBeenCalled()
})

const mixed = () =>
  useStore.setState({
    canvas: {
      id: 'c1',
      frames: [
        frame('f1', 'ShopHome', 0),
        {
          ...frame('f2', 'Cart', 500),
          ...mountedScreenFrameInput(
            { app: 'shop', branch: 'design', mountUrl: '/api/mounts/apps/shop/design/', updatedAt: null, screens: [] },
            { screen: 'Offers' },
          ),
        },
      ],
    } as never,
  })
const button = (label: string) =>
  [...document.body.querySelectorAll('button')].find((b) => b.textContent === label) ?? null

it('asks before a switch merges the branches on a page, and cancel changes nothing', async () => {
  mixed()
  await render(<MountBranchControl canEdit />)
  await choose('design')
  const option = q('mount-branch-option-design')
  expect(option?.textContent).toBe('Move 1?')
  expect(q('mount-branch-option-main')).not.toBeNull()
  expect(button('Cancel')).toBeNull()
  expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  expect(api.updateFrame).not.toHaveBeenCalled()
  await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(option?.textContent).toBe('design')
  expect(api.updateFrame).not.toHaveBeenCalled()
  await choose('design')
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(q('mount-branch-choices')).toBeNull()
  expect(api.updateFrame).not.toHaveBeenCalled()
  await choose('design')
  await click(q('mount-branch-option-design'))
  expect(urls()).toEqual(['/api/mounts/apps/shop/design/?screen=Home', '/api/mounts/apps/shop/design/?screen=Offers'])
})

it('labels a mixed page and marks every mounted branch', async () => {
  mixed()
  await render(<MountBranchControl canEdit />)
  expect(q('mount-branch-trigger')?.textContent).toBe('shop / mixed')
  await click(q('mount-branch-trigger'))
  const mounted = q('mount-branch-choices')!.querySelectorAll('button[aria-label$="(mounted)"]')
  expect([...mounted].map((option) => option.textContent)).toEqual(['main', 'design'])
})

it('asks the same from the insert offer on a page with two branches', async () => {
  mixed()
  const onClose = vi.fn()
  await render(<MountedScreenPicker onClose={onClose} />)
  await click(document.querySelectorAll('[data-testid="mounted-app-insert"]')[1]!)
  await click(q('mounted-switch'))
  expect(api.updateFrame).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect(q('mounted-switch')?.textContent).toBe('Move 1?')
  expect(button('Cancel')).toBeNull()
  expect(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).toHaveLength(1)
  await click(q('mounted-screen-input'))
  expect(q('mounted-switch')?.textContent).toBe('Switch to design')
  expect(api.updateFrame).not.toHaveBeenCalled()
  await click(q('mounted-switch'))
  await click(q('mounted-switch'))
  expect(urls()[0]).toBe('/api/mounts/apps/shop/design/?screen=Home')
  expect(onClose).toHaveBeenCalled()
})

it('keeps the offer and says so when the new screens are not created, then adds them on retry', async () => {
  const create = vi.spyOn(api, 'createFrame').mockRejectedValue(new Error('403'))
  await render(<MountBranchControl canEdit />)
  await choose('design')
  await click(q('mount-branch-add'))
  await act(async () => {})
  expect(useStore.getState().notice?.text).toContain('Couldn’t add')
  expect(q('mount-branch-add')!.textContent).toBe('+1 screen')
  create.mockImplementation((_, input) => Promise.resolve({ ...frame('f3', 'Offers', 0), ...input } as Frame))
  await click(q('mount-branch-add'))
  await act(async () => {})
  expect(frames()).toHaveLength(3)
  expect(q('mount-branch-add')).toBeNull()
  expect(button('Undo')).not.toBeNull()
})

it('keeps only the screens still to add after some were created', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.endsWith('index.json')
        ? json(200, [INDEX[0], { ...INDEX[1], screens: ['Home', 'Offers', 'Help'] }])
        : json(url.endsWith('meta.json') ? 404 : 200, {}),
    ),
  )
  vi.spyOn(api, 'createFrame')
    .mockImplementationOnce((_, input) => Promise.resolve({ ...frame('f3', 'Offers', 0), ...input } as Frame))
    .mockRejectedValue(new Error('500'))
  await render(<MountBranchControl canEdit />)
  await choose('design')
  expect(q('mount-branch-add')?.textContent).toBe('+2 screens')
  await click(q('mount-branch-add'))
  expect(vi.mocked(api.createFrame)).toHaveBeenCalledTimes(2)
  await act(async () => {})
  expect(useStore.getState().notice?.text).toContain('Added 1 of 2')
  expect(q('mount-branch-add')!.textContent).toBe('+1 screen')
})
