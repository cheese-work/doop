// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ accounts: vi.fn(), authorize: vi.fn(), connect: vi.fn(), disconnect: vi.fn() }))
vi.mock('../src/lib/auth', () => ({ authClient: { useSession: () => ({ data: { user: { id: 'alice' } } }) } }))
vi.mock('../src/lib/api', () => ({
  api: {
    modelAccounts: mocks.accounts,
    agentModels: async () => ({ models: [], live: false }),
    mistralSubAuthorize: mocks.authorize,
    connectMistralSub: mocks.connect,
    disconnectModelAccount: mocks.disconnect,
  },
}))
vi.mock('../src/lib/localAgent', () => ({ useLocalAgent: () => ({ enabled: false }) }))
vi.mock('../src/lib/store', () => ({
  useStore: Object.assign(
    (select: (state: { allowanceVersion: number }) => unknown) => select({ allowanceVersion: 0 }),
    { getState: () => ({ allowanceChanged: vi.fn() }) },
  ),
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/components/LocalClaude', () => ({ LocalClaudeRow: () => null }))
import { ModelAccountPanel } from '../src/components/ModelAccount'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const view = (state: 'absent' | 'signedOut' | 'connected') => ({
  accounts:
    state === 'absent'
      ? []
      : [
          {
            kind: 'mistral-sub',
            enabled: true,
            connectedAt: 1,
            email: 'alice@example.test',
            ...(state === 'signedOut' ? { signedOut: true } : {}),
          },
        ],
  default: 'mistral-sub',
  chatgptEnabled: false,
  mistralSubEnabled: true,
  menus: { 'mistral-sub': [] },
})
let root: Root
let container: HTMLDivElement
const button = (label: string) => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === label)
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
async function render(state: 'absent' | 'signedOut') {
  mocks.accounts.mockResolvedValue(view(state))
  await act(async () => root.render(<ModelAccountPanel />))
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.spyOn(window, 'open').mockReturnValue(null)
  mocks.authorize.mockResolvedValue({ url: 'https://mistral.test/authorize', catching: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(['absent', 'signedOut'] as const)(
  'finishes Le Chat loopback sign-in only after live credentials arrive (%s)',
  async (state) => {
    await render(state)
    if (state === 'signedOut') expect(container.textContent).toContain('Signed out — Mistral ended this sign-in')
    await act(async () => button(state === 'signedOut' ? 'Reconnect' : 'Connect')!.click())
    expect(mocks.authorize).toHaveBeenCalledOnce()
    expect(window.open).toHaveBeenCalledWith('https://mistral.test/authorize', '_blank', 'noopener')
    await tick()
    expect(button('Cancel')).toBeDefined()
    mocks.accounts.mockResolvedValue(view('connected'))
    await tick()
    expect(container.textContent).toContain('alice@example.test')
    expect(container.textContent).not.toContain('Signed out')
    expect(button('Cancel')).toBeUndefined()
    expect(button('Reconnect')).toBeUndefined()
    expect(mocks.disconnect).not.toHaveBeenCalled()
  },
)

it('reconnects in place with a pasted redirect and can restart after an invalid code', async () => {
  mocks.authorize.mockResolvedValue({ url: 'https://mistral.test/authorize', catching: false })
  await render('signedOut')
  await act(async () => button('Reconnect')!.click())
  const input = container.querySelector('input')!
  const redirect = 'http://127.0.0.1:8766/callback?code=test'
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, redirect)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  mocks.connect.mockRejectedValueOnce(new Error('Invalid code'))
  await act(async () => button('Finish connecting')!.click())
  expect(container.textContent).toContain('Invalid code')
  await act(async () => button('Cancel')!.click())
  await act(async () => button('Reconnect')!.click())
  const retryInput = container.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(retryInput, redirect + '-retry')
    retryInput.dispatchEvent(new Event('input', { bubbles: true }))
  })
  mocks.connect.mockResolvedValue(view('connected'))
  await act(async () => button('Finish connecting')!.click())
  expect(mocks.connect).toHaveBeenLastCalledWith(redirect + '-retry')
  expect(container.textContent).not.toContain('Signed out')
  expect(button('Finish connecting')).toBeUndefined()
  expect(mocks.disconnect).not.toHaveBeenCalled()
})

it('stops polling when a reconnect is cancelled', async () => {
  await render('signedOut')
  await act(async () => button('Reconnect')!.click())
  await tick()
  await act(async () => button('Cancel')!.click())
  mocks.accounts.mockClear()
  await tick()
  expect(mocks.accounts).not.toHaveBeenCalled()
  expect(button('Reconnect')).toBeDefined()
})
