import { createAuthClient } from 'better-auth/react'
import { oneTimeTokenClient } from 'better-auth/client/plugins'
import { oauthProviderClient } from '@better-auth/oauth-provider/client'

import { authorizeResumePath, signedQueryStale } from '../../shared/signInPath'

/** Signs the page's authorize request again when its signature has run out. An agent's
 *  authorize request sends a signed-out browser to the sign-in page with the request in the
 *  page's query, signed by the server for ten minutes, and the server refuses any sign-in,
 *  sign-up, SSO start or password reset that carries a spent one (400 `invalid_signature`): a
 *  page left open that long answered "Something went wrong" to a correct password. Going back
 *  into the authorize endpoint gets the same request signed afresh; a fetch is answered with
 *  the address instead of a redirect. Someone who signed in meanwhile in another tab is sent
 *  on to where the request now leads (the consent page). */
async function refreshStaleAuthorizeQuery(): Promise<void> {
  if (!signedQueryStale(location.search, performance.now())) return
  try {
    const res = await fetch(authorizeResumePath(location.search), { headers: { accept: 'application/json' } })
    const next = (await res.json()) as { url?: unknown }
    if (typeof next.url !== 'string') return
    const url = new URL(next.url, location.origin)
    if (url.origin === location.origin && url.pathname === location.pathname)
      history.replaceState(history.state, '', url.pathname + url.search)
    else location.assign(url)
  } catch {
    /* unreachable: the request goes out as it is and says so itself */
  }
}

/** Runs ahead of the OAuth provider plugin, which reads the page's query for every request. */
const freshAuthorizeQuery = {
  id: 'doop-fresh-authorize-query',
  fetchPlugins: [
    {
      id: 'doop-fresh-authorize-query',
      name: 'doop-fresh-authorize-query',
      hooks: {
        async onRequest<T extends { method?: string }>(context: T): Promise<T> {
          if (context.method !== 'GET') await refreshStaleAuthorizeQuery()
          return context
        },
      },
    },
  ],
}

/** Same-origin better-auth client — cookies do the rest. The one-time token
 *  plugin carries a sign-in from the system browser into the desktop shell
 *  (src/lib/desktopAuth.ts). The OAuth provider plugin sends the sign-in page's
 *  own query along with a sign-in when it is an agent's interrupted authorize
 *  request (signed by the server), so the server answers with where that
 *  request goes next. SSO needs no plugin: better-auth 1.7 signs a generic
 *  OAuth provider in through `signIn.social`, like Google. */
export const authClient = createAuthClient({
  plugins: [oneTimeTokenClient(), freshAuthorizeQuery, oauthProviderClient()],
})
