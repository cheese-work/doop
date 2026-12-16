/**
 * The origins this instance answers on, for the browser to recognise its own
 * asset URLs by (CHE-13222). A frame's HTML stores canonical asset URLs built
 * from `BETTER_AUTH_URL` (`/a/<id>.<ext>`), which may differ from the origin
 * the page was opened on (a tailnet host vs. the public hostname behind an
 * access proxy). Every origin listed here serves the same assets, so the page
 * fetches them through its own origin.
 */
export function sameInstanceOrigins(authUrl: string, trusted: readonly string[]): string[] {
  const out = new Set<string>()
  for (const raw of [authUrl, ...trusted]) {
    try {
      const url = new URL(raw)
      if (url.protocol === 'http:' || url.protocol === 'https:') out.add(url.origin)
    } catch {
      /* a malformed entry names no origin */
    }
  }
  return [...out]
}
