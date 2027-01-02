/**
 * Live refresh of a hosted Compose mount (CHE-12866): `GET /api/mounts/apps/<app>/<branch>/…` serves the Wasm
 * build GitHub/X99 published, and its `meta.json` carries the `buildId` of that build. When the id advances the
 * mount iframe reloads with `?v=<buildId>` so the browser never keeps the old bundle.
 */

const APP_MOUNT_PATH = /^\/api\/mounts\/apps\/([^/]+)\/([^/]+)(?:\/|$)/

/** The app of a hosted app mount URL, or null for any other mount. */
export function mountAppSlug(mountUrl: string): string | null {
  return APP_MOUNT_PATH.exec(new URL(mountUrl, 'http://doop.invalid').pathname)?.[1] ?? null
}

/** The `meta.json` of a hosted app mount URL, or null for any other mount. */
export function mountMetaUrl(mountUrl: string): string | null {
  try {
    const u = new URL(mountUrl, 'http://doop.invalid')
    const m = APP_MOUNT_PATH.exec(u.pathname)
    if (!m) return null
    const path = `/api/mounts/apps/${m[1]}/${m[2]}/meta.json`
    return /^https?:\/\//i.test(mountUrl) ? `${u.origin}${path}` : path
  } catch {
    return null
  }
}

/** The mount URL with its cache-busting `v` set to the build; unchanged without a build id. */
export function withBuildId(mountUrl: string, buildId: string | null): string {
  if (!buildId) return mountUrl
  try {
    const absolute = /^https?:\/\//i.test(mountUrl)
    const u = new URL(mountUrl, 'http://doop.invalid')
    u.searchParams.set('v', buildId)
    return absolute ? u.toString() : `${u.pathname}${u.search}${u.hash}`
  } catch {
    return mountUrl
  }
}

/** The build id `meta.json` reports, or null when it cannot be read (offline, 404, no `buildId`). */
export async function fetchBuildId(
  metaUrl: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const res = await fetchImpl(metaUrl, { cache: 'no-store', signal })
    if (!res.ok) return null
    const body: unknown = await res.json()
    const id = (body as { buildId?: unknown } | null)?.buildId
    if (typeof id === 'string' && id.trim()) return id.trim()
    if (typeof id === 'number' && Number.isFinite(id)) return String(id)
    return null
  } catch {
    return null
  }
}

/**
 * What the preview url itself answers (CHE-13350): `serves` for a 2xx page, `missing` for a 404/410 of any content type
 * or a 2xx that is a JSON or plain-text error body, `auth` for a 401/403 (the viewer must sign in, RC-445), `unknown` for anything else (5xx, offline, a timeout) so the
 * caller keeps whatever it is showing.
 */
export async function probePreview(
  previewUrl: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<'serves' | 'missing' | 'auth' | 'unknown'> {
  try {
    const res = await fetchImpl(previewUrl, { cache: 'no-store', signal })
    if (res.status === 401 || res.status === 403) return 'auth'
    if (res.status === 404 || res.status === 410) return 'missing'
    if (!res.ok) return 'unknown'
    const type = res.headers.get('content-type')?.toLowerCase() ?? ''
    return type.startsWith('application/json') || type.startsWith('text/plain') ? 'missing' : 'serves'
  } catch {
    return 'unknown'
  }
}

/** `<app>/<branch>` of a hosted app mount, decoded, for a message; the path itself for any other mount. */
export function describeMount(mountUrl: string): string {
  try {
    const u = new URL(mountUrl, 'http://doop.invalid')
    const m = APP_MOUNT_PATH.exec(u.pathname)
    if (m) return `${decodeURIComponent(m[1]!)}/${decodeURIComponent(m[2]!)}`
    return u.pathname
  } catch {
    return mountUrl
  }
}

/** True when a loaded mount frame's document is a JSON or plain-text answer (an error body), not an HTML page. */
export function mountDocumentIsError(doc: Document | null | undefined): boolean {
  try {
    const type = doc?.contentType?.toLowerCase() ?? ''
    return type.startsWith('application/json') || type.startsWith('text/plain')
  } catch {
    return false
  }
}
