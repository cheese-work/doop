/* The app's sign-in page. Every server redirect that needs someone signed in
   goes here, never to `/`: a deployment may serve a landing page at a
   signed-out `/`, which has no sign-in form. The page resumes an
   interrupted flow from its query (`redirect_to`, an MCP authorize request). */
export const SIGN_IN_PATH = '/auth'

const ERROR_PARAMS = ['error', 'error_description']

/** What the OAuth provider adds to an authorize request when it signs it for the sign-in
 *  page (`@better-auth/oauth-provider`'s signed query): not part of the request itself. */
const SIGNATURE_PARAMS = ['sig', 'exp', 'ba_iat', 'ba_pl', 'ba_param']

/** The authorize endpoint with the request the sign-in page was opened for, to go back into
 *  once someone is signed in. `prompt=login` is dropped: it is what sent the browser here, and
 *  kept, it would send it here again. */
export function authorizeResumePath(search: string): string {
  const params = new URLSearchParams(withoutSignInError(search))
  for (const name of SIGNATURE_PARAMS) params.delete(name)
  const prompt = (params.get('prompt') ?? '').split(' ').filter((value) => value && value !== 'login')
  if (prompt.length) params.set('prompt', prompt.join(' '))
  else params.delete('prompt')
  return `/api/auth/oauth2/authorize?${params}`
}

/** `search` without a provider's error parameters, keeping everything else
 *  (an interrupted MCP authorize request above all). Leading `?` or none. */
export function withoutSignInError(search: string): string {
  const params = new URLSearchParams(search)
  for (const name of ERROR_PARAMS) params.delete(name)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

/** How long before a signed request's expiry it is already treated as run out. */
const SIGNED_QUERY_MARGIN_MS = 30_000

/** Whether the sign-in page's signed authorize request (the provider signs it for ten minutes)
 *  has run out, or is about to. The server refuses every sign-in sent with one that has, so a
 *  page left open is then no use until the request is signed again (`authorizeResumePath`).
 *  `pageAgeMs` is how long this page has been open: the browser's clock may be off, but a page
 *  open for longer than the request was signed for holds a spent one whatever the clock says. */
export function signedQueryStale(search: string, pageAgeMs: number, now = Date.now()): boolean {
  const params = new URLSearchParams(search)
  if (!params.has('sig')) return false
  const expiresAt = Number(params.get('exp')) * 1000
  if (!Number.isFinite(expiresAt) || expiresAt <= 0) return false
  if (now > expiresAt - SIGNED_QUERY_MARGIN_MS) return true
  const issuedAt = Number(params.get('ba_iat'))
  return issuedAt > 0 && pageAgeMs > expiresAt - issuedAt - SIGNED_QUERY_MARGIN_MS
}
