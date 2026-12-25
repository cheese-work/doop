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
import { detectMountUrl } from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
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
  await act(async () => {
    q('mount-branch-trigger')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  })
  await click(q(`mount-branch-option-${branch}`))
  await act(async () => {})
}

it('shows the app, branch and commit of the page’s screens', async () => {
  await render(<MountBranchControl canEdit />)
  expect(q('mount-branch-trigger')!.textContent).toBe('shop · main · aaaaaaa')
})

it('shows a viewer the same, with nothing to choose', async () => {
  await render(<MountBranchControl canEdit={false} />)
  expect(q('mount-branch-label')!.textContent).toBe('shop · main · aaaaaaa')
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
  expect(q('mount-branch-result')!.textContent).toContain('Not in design: Cart')
  expect(q('mount-branch-add')!.textContent).toBe('Add 1 new screen')
  expect(create).not.toHaveBeenCalled()
  await act(async () => {
    await undo()
  })
  expect(urls()).toEqual(['/api/mounts/apps/shop/main/?screen=ShopHome', '/api/mounts/apps/shop/main/?screen=Cart'])
})

it('says "not built" and changes nothing when the chosen branch has no build behind it', async () => {
  await render(<MountBranchControl canEdit />)
  unpublished = true
  await choose('design')
  expect(q('mount-branch-error')!.textContent).toContain('design is not built')
  expect(api.updateFrame).not.toHaveBeenCalled()
})

it('labels screens whose branch is no longer published as not built', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => (url.endsWith('index.json') ? json(200, [INDEX[1]]) : json(404, {}))),
  )
  await render(<MountBranchControl canEdit />)
  expect(q('mount-branch-trigger')!.textContent).toBe('shop · main · not built')
})

it('says how many screens could not be saved, and undo covers the ones that were', async () => {
  vi.mocked(api.updateFrame).mockImplementationOnce((id, patch) => {
    const current = frames().find((f) => f.id === id)!
    return Promise.resolve({ ...current, ...patch, updatedAt: 2 })
  })
  vi.mocked(api.updateFrame).mockImplementationOnce(() => Promise.reject(new Error('409')))
  await render(<MountBranchControl canEdit />)
  await choose('design')
  expect(q('mount-branch-error')!.textContent).toContain('1 of 2')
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
  expect(q('mounted-switch-offer')!.textContent).toContain('This page already shows shop / main')
  await click(q('mounted-switch'))
  await act(async () => {})
  expect(create).not.toHaveBeenCalled()
  expect(urls()[0]).toBe('/api/mounts/apps/shop/design/?screen=Home')
  expect(onClose).toHaveBeenCalled()
})
