// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/* in place before the auth client loads: it keeps the fetch it finds then */
const fetchMock = vi.hoisted(() => {
  const mock = vi.fn()
  globalThis.fetch = mock
  return mock
})
import { authClient } from '../src/lib/auth'

/* The sign-in page an agent's authorize request opened, left open past the ten minutes the
   server signed that request for. The server refuses a sign-in sent with the spent signature
   (400 invalid_signature), which the page showed as "Something went wrong" for a correct
   password, so the request is signed again first. */

const REQUEST = 'response_type=code&client_id=abc&redirect_uri=http%3A%2F%2F127.0.0.1%3A9%2Fcb&scope=openid'
const signedAt = (issuedMs: number, sig: string) =>
  `${REQUEST}&exp=${Math.floor(issuedMs / 1000) + 600}&ba_iat=${issuedMs}&ba_param=client_id&sig=${sig}`

let calls: { url: string; body: Record<string, unknown> | null }[]
let authorizeAnswer: string

beforeEach(() => {
  calls = []
  authorizeAnswer = `/auth?${signedAt(Date.now(), 'fresh')}`
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    calls.push({ url, body })
    if (url.includes('/api/auth/oauth2/authorize')) return Response.json({ redirect: true, url: authorizeAnswer })
    return Response.json({ redirect: false, token: 't', user: { id: 'u' } })
  })
})
afterEach(() => {
  fetchMock.mockReset()
  history.replaceState(null, '', '/')
})

const signInBody = () => calls.find((call) => call.url.includes('/sign-in/email'))?.body

it('signs a spent authorize request again before it signs in', async () => {
  history.replaceState(null, '', `/auth?${signedAt(Date.now() - 11 * 60_000, 'spent')}`)
  await authClient.signIn.email({ email: 'a@doop.test', password: 'password12345' })

  const resigned = calls.find((call) => call.url.includes('/api/auth/oauth2/authorize'))
  expect(resigned, 'the request goes back into the authorize endpoint').toBeDefined()
  expect(new URL(resigned!.url, 'http://doop.test').searchParams.has('sig')).toBe(false)
  expect(new URLSearchParams(String(signInBody()?.oauth_query)).get('sig')).toBe('fresh')
  expect(new URLSearchParams(location.search).get('sig')).toBe('fresh')
})

it('leaves a request that is still good alone', async () => {
  history.replaceState(null, '', `/auth?${signedAt(Date.now() - 60_000, 'good')}`)
  await authClient.signIn.email({ email: 'a@doop.test', password: 'password12345' })

  expect(calls.some((call) => call.url.includes('/api/auth/oauth2/authorize'))).toBe(false)
  expect(new URLSearchParams(String(signInBody()?.oauth_query)).get('sig')).toBe('good')
})

it('signs in as before from a page that holds no authorize request', async () => {
  history.replaceState(null, '', '/auth')
  await authClient.signIn.email({ email: 'a@doop.test', password: 'password12345' })

  expect(calls).toHaveLength(1)
  expect(signInBody()).not.toHaveProperty('oauth_query')
})
