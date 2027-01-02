// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

vi.mock('../src/App', () => ({ navigate: vi.fn() }))
vi.mock('../src/lib/posthog', () => ({ openSupportChat: vi.fn() }))
vi.mock('../src/lib/store', () => ({ useStore: () => vi.fn(), canEditOpenCanvas: vi.fn() }))
vi.mock('../src/lib/comments', () => ({ useOpenThreadCount: () => 0 }))
vi.mock('../src/components/PeerAvatars', () => ({ PresenceFace: () => null }))
/* upstream's account menu (it replaced the rail's own self row) has its own menu; the help menu's stamp is under test */
vi.mock('../src/components/DashShell', () => ({ AccountMenu: () => null }))
vi.mock('../src/components/ui/tooltip', () => ({ Tooltip: ({ children }: { children: ReactNode }) => children }))
vi.mock('../src/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
  DropdownMenuItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => children,
}))
import { SideRail } from '../src/components/SideRail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('shows the cached stamp in the canvas help menu', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ label: '0.15.0-20261211-0844', commit: '12345678' }) })
  vi.stubGlobal('fetch', fetchMock)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () =>
    root.render(
      <SideRail
        style={{}}
        agentsOpen
        inspectorOpen
        inspectorAvailable={false}
        onToggleAgents={() => {}}
        onToggleInspector={() => {}}
      />,
    ),
  )
  const stamp = container.querySelector('[role="menu"] p')
  expect(stamp?.textContent).toBe('0.15.0-20261211-0844')
  expect(stamp?.getAttribute('title')).toBe('12345678')
  expect(fetchMock).toHaveBeenCalledTimes(1)
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('offers a guest no changelog link, which would only open sign-in', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
  const container = document.createElement('div')
  const root = createRoot(container)
  const rail = (guest: boolean) => (
    <SideRail
      style={{}}
      guest={guest}
      agentsOpen
      inspectorOpen
      inspectorAvailable={false}
      onToggleAgents={() => {}}
      onToggleInspector={() => {}}
    />
  )
  await act(async () => root.render(rail(false)))
  expect(container.querySelector('a[href="/changelog"]')).not.toBeNull()
  await act(async () => root.render(rail(true)))
  expect(container.querySelector('a[href="/changelog"]')).toBeNull()
  expect(container.querySelector('a[href="/docs"]')).not.toBeNull()
  act(() => root.unmount())
  vi.unstubAllGlobals()
})
