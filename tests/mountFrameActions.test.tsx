// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Frame } from '../shared/types'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { ContextMenu, ContextMenuTrigger } from '../src/components/ui/context-menu'
import { FrameContextMenu } from '../src/components/FrameContextMenu'
import { Inspector } from '../src/components/Inspector'
import { api } from '../src/lib/api'
import { requestMountSnapshot } from '../src/lib/neutralMountBridge'
import { useStore } from '../src/lib/store'
import { useFrameSaves } from '../src/lib/frameSaves'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/neutralMountBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/neutralMountBridge')>()),
  requestMountSnapshot: vi.fn(async () => new Blob(['live-png'], { type: 'image/png' })),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const META = '<meta name="doop-extension-mount" content="https://x.test/m">'
const frame: Frame = {
  id: 'mf',
  canvasId: 'c',
  name: 'Live screen',
  x: 0,
  y: 0,
  width: 320,
  height: 200,
  html: `<!doctype html><html><head>${META}</head><body></body></html>`,
  createdAt: 1,
  updatedAt: 10,
  updatedBy: 'Designer',
}
let root: Root
let container: HTMLDivElement
let written: Blob[]
let texts: string[]

beforeEach(() => {
  written = []
  texts = []
  useStore.getState().setCanvas({ id: 'c', name: 'Canvas', frames: [frame], createdAt: 1, updatedAt: 10 })
  useStore.setState({ streams: {}, notice: null })
  useFrameSaves.setState({ pending: {} })
  vi.mocked(requestMountSnapshot).mockClear()
  vi.stubGlobal(
    'ClipboardItem',
    class {
      readonly types: string[]
      private readonly items: Record<string, Promise<Blob>>
      constructor(items: Record<string, Promise<Blob>>) {
        this.items = items
        this.types = Object.keys(items)
      }
      getType(type: string) {
        return this.items[type]!
      }
    },
  )
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      write: async (items: ClipboardItem[]) => {
        for (const item of items) {
          const type = (item as unknown as { types: string[] }).types[0]!
          const blob = await item.getType(type)
          if (type === 'text/plain') texts.push(await blob.text())
          else written.push(blob)
        }
      },
      writeText: async (t: string) => void texts.push(t),
    },
  })
  vi.spyOn(api, 'uploadAsset').mockResolvedValue({ url: 'https://doop.test/a/snap.png', mime: 'image/png', size: 8 })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  URL.createObjectURL = vi.fn(() => 'blob:x')
  URL.revokeObjectURL = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root.render(
      <TooltipProvider>
        <Inspector frame={frame} />
        <ContextMenu>
          <ContextMenuTrigger>
            <span data-test-menu>Frame</span>
          </ContextMenuTrigger>
          <FrameContextMenu frame={frame} at={{ current: { x: 0, y: 0 } }} />
        </ContextMenu>
      </TooltipProvider>,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement
function openMenu() {
  act(() => {
    container
      .querySelector('[data-test-menu]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }))
  })
}
const menuItem = (label: string) =>
  [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent?.startsWith(label)) as HTMLElement

it('Inspector: Copy as PNG, Export, Copy image URL and Pin as reference all act on the live mount', async () => {
  await act(async () => button('Copy as PNG').click())
  expect(requestMountSnapshot).toHaveBeenCalledWith('mf', 2, undefined, 'fullFrame')
  await vi.waitFor(() => expect(written).toHaveLength(1))
  expect(written[0]!.type).toBe('image/png')

  vi.mocked(requestMountSnapshot).mockClear()
  await act(async () => button('Export').click())
  expect(requestMountSnapshot).toHaveBeenCalledWith('mf', 2, undefined, 'fullFrame')

  await act(async () => button('Copy image URL').click())
  await vi.waitFor(() => expect(texts).toEqual(['https://doop.test/a/snap.png']))

  const pin = vi.spyOn(api, 'pinReference').mockResolvedValue(undefined as never)
  await act(async () => button('Pin as reference').click())
  await vi.waitFor(() => expect(pin).toHaveBeenCalledWith('c', 'mf', 'https://doop.test/a/snap.png'))
})

it('context menu: Copy as PNG and Copy image URL use the live snapshot; Duplicate keeps the mount', async () => {
  openMenu()
  await act(async () => menuItem('Copy as PNG').click())
  await vi.waitFor(() => expect(written).toHaveLength(1))
  expect(written[0]!.type).toBe('image/png')

  openMenu()
  await act(async () => menuItem('Copy image URL').click())
  await vi.waitFor(() => expect(texts).toContain('https://doop.test/a/snap.png'))
  expect(useStore.getState().notice?.text).toBe('Image URL copied')

  const create = vi.spyOn(api, 'createFrame').mockResolvedValue({ ...frame, id: 'copy' })
  openMenu()
  await act(async () => menuItem('Duplicate').click())
  await vi.waitFor(() => expect(create).toHaveBeenCalled())
  expect(create.mock.calls[0]![1].html).toContain(META)
})

it('context menu: Hide leaves the mount metadata alone', async () => {
  const update = vi.spyOn(api, 'updateFrame').mockImplementation(async (id, patch) => ({ ...frame, ...patch, id }))
  openMenu()
  await act(async () => menuItem('Hide').click())
  await vi.waitFor(() => expect(update).toHaveBeenCalled())
  expect(update.mock.calls[0]![1]).toEqual({ hidden: true })
  expect(useStore.getState().canvas!.frames[0]!.html).toContain(META)
})

it('context menu: Copy and Paste preserve the mount document', async () => {
  const create = vi.spyOn(api, 'createFrame').mockResolvedValue({ ...frame, id: 'pasted' })
  openMenu()
  await act(async () => menuItem('Copy').click())
  openMenu()
  await act(async () => menuItem('Paste').click())
  await vi.waitFor(() => expect(create).toHaveBeenCalled())
  expect(create.mock.calls[0]![1].html).toContain(META)
})

it('context menu: Lock, approval and Delete operate on the mount frame', async () => {
  const update = vi.spyOn(api, 'updateFrame').mockResolvedValue({ ...frame, locked: true })
  const approve = vi.spyOn(api, 'setFrameApproval').mockResolvedValue({ ...frame, updatedAt: 11 })
  const remove = vi.spyOn(api, 'deleteFrame').mockResolvedValue(undefined as never)
  openMenu()
  await act(async () => menuItem('Mark ready for dev').click())
  expect(approve).toHaveBeenCalledWith('mf', 'ready_for_dev', 10)
  expect(useStore.getState().canvas!.frames[0]!.html).toContain(META)
  openMenu()
  await act(async () => menuItem('Lock').click())
  expect(update).toHaveBeenCalledWith('mf', { locked: true })
  expect(useStore.getState().canvas!.frames[0]!.html).toContain(META)
  openMenu()
  await act(async () => menuItem('Unlock').click())
  openMenu()
  await act(async () => menuItem('Delete frame').click())
  expect(remove).toHaveBeenCalledWith('mf')
})
