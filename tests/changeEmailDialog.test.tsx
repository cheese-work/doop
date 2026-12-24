// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ $fetch: vi.fn() }))
vi.mock('../src/lib/auth', () => ({ authClient: auth }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
import { ChangeEmailDialog } from '../src/components/ChangeEmail'
import {
  emailChangeAwaitsSignIn,
  landingMessage,
  readEmailChangeLanding,
  withoutEmailChangeLanding,
} from '../src/lib/emailChange'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  auth.$fetch.mockReset()
})

function dialog(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!found) throw new Error('no dialog')
  return found
}

async function type(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function submit() {
  const send = [...dialog().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Send link')!
  expect(send.disabled).toBe(false)
  await act(async () => send.click())
}

async function open(onSent = vi.fn()) {
  await act(async () =>
    root.render(<ChangeEmailDialog currentEmail="ada@old.test" onClose={vi.fn()} onSent={onSent} />),
  )
  await type('#change-email-address', ' ada@new.test ')
  await type('#change-email-password', 'password12345')
  return onSent
}

function refused(code: string, message: string, details: Record<string, unknown> = {}) {
  return { data: null, error: { status: 400, statusText: 'Bad Request', code, message, ...details } }
}

it('asks for the password and says the first link goes to the current address', async () => {
  auth.$fetch.mockResolvedValue({ data: { status: true }, error: null })
  const onSent = await open()
  expect(dialog().textContent).toContain('We send a link to ada@old.test to confirm it is you')
  await submit()
  expect(auth.$fetch).toHaveBeenCalledWith('/change-email', {
    method: 'POST',
    body: { newEmail: 'ada@new.test', password: 'password12345' },
  })
  expect(onSent).toHaveBeenCalled()
})

it("names the server's refusals in the app's words, with the allowed domains", async () => {
  const onSent = await open()
  auth.$fetch.mockResolvedValueOnce(refused('INVALID_PASSWORD', 'Invalid password'))
  await submit()
  expect(dialog().textContent).toContain('That password is not right')

  auth.$fetch.mockResolvedValueOnce(
    refused('EMAIL_DOMAIN_RESTRICTED', 'Sign-in emails here are @a.test addresses.', {
      domains: ['@a.test', '@b.test'],
    }),
  )
  await submit()
  expect(dialog().textContent).toContain('Sign-in emails here are @a.test, @b.test addresses')

  auth.$fetch.mockResolvedValueOnce(refused('EMAIL_IS_SAME', 'That is already your sign-in email.'))
  await submit()
  expect(dialog().textContent).toContain('That is already your sign-in email')
  expect(onSent).not.toHaveBeenCalled()
})

it("shows the server's words for a refusal it does not know", async () => {
  await open()
  auth.$fetch.mockResolvedValueOnce({
    data: null,
    error: { status: 429, statusText: 'Too Many Requests', message: 'Too many requests. Please try again later.' },
  })
  await submit()
  expect(dialog().textContent).toContain('Too many requests. Please try again later.')
})

it('reads where a link landed, and drops only its own parameters', () => {
  const done = readEmailChangeLanding('?pane=account&email-change=done')
  expect(done && landingMessage(done)).toEqual({ key: 'account.emailChangeDone', failed: false })
  const other = readEmailChangeLanding('?pane=account&email-change=done&error=INVALID_USER')
  expect(other && landingMessage(other)).toEqual({ key: 'account.emailChangeOtherAccount', failed: true })
  const unknown = readEmailChangeLanding('?email-change=confirmed&error=SOMETHING_ELSE')
  expect(unknown && landingMessage(unknown)).toEqual({ key: 'account.emailChangeLinkUsed', failed: true })
  expect(readEmailChangeLanding('?pane=account&error=INVALID_USER')).toBeNull()
  expect(withoutEmailChangeLanding('?pane=account&email-change=done&error=TOKEN_EXPIRED')).toBe('?pane=account')
  const viewing = readEmailChangeLanding('?email-change=done&error=VIEWING_AS')
  expect(viewing && landingMessage(viewing)).toEqual({ key: 'account.emailChangeViewingAs', failed: true })
})

it('knows the sign-in page is holding a change’s link, and nothing else', () => {
  const held = `/api/auth/verify-email?token=abc&callbackURL=${encodeURIComponent('/settings?pane=account')}`
  expect(emailChangeAwaitsSignIn(`?redirect_to=${encodeURIComponent(held)}`)).toBe(true)
  expect(emailChangeAwaitsSignIn(`?redirect_to=${encodeURIComponent('/c/abc')}`)).toBe(false)
  expect(
    emailChangeAwaitsSignIn(`?redirect_to=${encodeURIComponent('https://evil.test/api/auth/verify-email?x')}`),
  ).toBe(false)
  expect(emailChangeAwaitsSignIn('')).toBe(false)
})
