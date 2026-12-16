/**
 * Same-instance assets for sandboxed frames (CHE-13222).
 *
 * A frame is an opaque-origin iframe, so an image it loads (`/a/<id>.png`, a
 * background, an icon, a stock photo) travels without the page's cookies. On
 * an instance behind an access proxy (Cloudflare Access) that request is
 * refused, and a frame whose HTML names another origin of the same instance
 * (the stored URL is built from `BETTER_AUTH_URL`) cannot reach it at all.
 *
 * The page can: it is on the right origin and holds the session. So it
 * fetches those assets itself through its own origin and hands the bytes in:
 *   - live frames (`sandbox="allow-scripts"`) get Blobs by postMessage and the
 *     runtime points the elements at iframe-local object URLs
 *     (`frameAssetRuntime.ts`);
 *   - display-only previews (`sandbox=""`) get `data:` URLs in the `srcDoc`.
 * The saved HTML is never touched: it keeps the canonical URL.
 */

/** Paths this instance serves as assets; nothing else is ever fetched by the page on a frame's behalf. */
const ASSET_PATH = /^\/(?:a|bg|icons\/iconify|photos\/pexels)\/[^\s"'()<>,\\]+$/

/**
 * Where an asset URL starts inside a string (an attribute, a stylesheet, a
 * page of HTML): after whitespace, a quote, `(`, `,`, `=`, `;` or `>`, an
 * optional http(s) origin, then one of the asset paths. The lookbehind keeps
 * `https://cdn.example/x/a/y.png` from matching at its `/a/`. Shared with the
 * frame runtime, which builds its own RegExp from this source.
 */
export const ASSET_URL_PATTERN =
  '(?<![^\\s"\'(,=;>])(?:https?:\\/\\/[^\\s"\'()<>,\\/\\\\]+)?\\/(?:a|bg|icons\\/iconify|photos\\/pexels)\\/[^\\s"\'()<>,\\\\]+'

/** the most bytes of fetched assets kept; the least recently used go first */
const MAX_CACHE_BYTES = 48 * 1024 * 1024
/** the most assets one request from a frame is served */
const MAX_REQUEST_URLS = 200
/** how long a request waits for the instance's origins before assuming there are none */
const ORIGINS_WAIT_MS = 3000

let origins: readonly string[] = []
let originsKnown: Promise<void>
let announceOrigins: () => void
function resetOriginsGate(): void {
  originsKnown = new Promise<void>((resolve) => {
    announceOrigins = resolve
  })
}
resetOriginsGate()

/** The origins `/api/me` reports for this instance (`shared/assetOrigins.ts`). */
export function setAssetOrigins(next: readonly string[]): void {
  origins = next
  announceOrigins()
}

function pageOrigin(): string | null {
  return typeof location === 'undefined' ? null : location.origin
}

/**
 * The same-origin path (`/a/<id>.png?x`) of an asset URL this instance serves
 * (a root-relative path, this page's origin, or one of the instance's own
 * origins), or null for anything else: a third party's image is never
 * rewritten or fetched.
 */
export function toSameOriginAssetPath(
  url: string,
  instanceOrigins: readonly string[] = origins,
  page: string | null = pageOrigin(),
): string | null {
  if (!page) return null
  let parsed: URL
  try {
    parsed = new URL(decodeEntities(url), page)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.origin !== page && !instanceOrigins.includes(parsed.origin)) return null
  const path = parsed.pathname + parsed.search
  return ASSET_PATH.test(path) ? path : null
}

function decodeEntities(text: string): string {
  return text.replace(/&amp;/g, '&')
}

/* the end of a URL inside escaped HTML: a closing quote or tag bracket written as an entity */
const ENTITY_END = /&(?:quot|apos|lt|gt|#34|#39|#x22|#x27|#60|#62);/i

/** Every asset URL candidate in a page of HTML or CSS, as written (entities and all). */
function candidates(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(new RegExp(ASSET_URL_PATTERN, 'g'))) {
    found.add(match[0].split(ENTITY_END)[0] ?? match[0])
  }
  return [...found]
}

/** The distinct same-instance asset URLs in `text`, as written. */
export function extractAssetUrls(text: string, instanceOrigins: readonly string[] = origins): string[] {
  return candidates(text).filter((url) => toSameOriginAssetPath(url, instanceOrigins) !== null)
}

/* ---- the page's own fetches ---- */

/* the bytes by path, oldest first: a Map keeps insertion order, and a hit moves its entry to the end */
const blobs = new Map<string, Promise<Blob | null>>()
const blobSizes = new Map<string, number>()
const dataUrls = new Map<string, Promise<string | null>>()
let cachedBytes = 0

function evict(path: string): void {
  blobs.delete(path)
  dataUrls.delete(path)
  cachedBytes -= blobSizes.get(path) ?? 0
  blobSizes.delete(path)
}

function remember(path: string, blob: Blob): void {
  blobSizes.set(path, blob.size)
  cachedBytes += blob.size
  for (const oldest of blobs.keys()) {
    if (cachedBytes <= MAX_CACHE_BYTES || oldest === path) break
    evict(oldest)
  }
}

async function download(path: string): Promise<Blob | null> {
  const res = await fetch(path, { credentials: 'same-origin' })
  if (!res.ok) return null
  const blob = await res.blob()
  /* a login page that answers 200 is not the picture */
  return blob.type.startsWith('text/html') ? null : blob
}

/** The asset's bytes, fetched once through this page's origin; null when it cannot be read (never throws). */
export function fetchAssetBlob(path: string): Promise<Blob | null> {
  const hit = blobs.get(path)
  if (hit) {
    blobs.delete(path)
    blobs.set(path, hit)
    return hit
  }
  const pending = download(path).then(
    (blob) => {
      if (blobs.get(path) !== pending) return blob
      if (blob) remember(path, blob)
      else blobs.delete(path) // a failure is tried again on the next ask
      return blob
    },
    () => {
      if (blobs.get(path) === pending) blobs.delete(path)
      return null
    },
  )
  blobs.set(path, pending)
  return pending
}

function toDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(blob)
  })
}

async function assetDataUrl(path: string): Promise<string | null> {
  const known = dataUrls.get(path)
  if (known) return known
  const made = fetchAssetBlob(path).then((blob) => (blob ? toDataUrl(blob) : null))
  dataUrls.set(path, made)
  const url = await made
  if (!url && dataUrls.get(path) === made) dataUrls.delete(path)
  return url
}

/* ---- live frames ---- */

/**
 * Answer a frame runtime's `doop:assets-request`: fetch what it names (only
 * what this instance serves) and post the bytes back to that window. A failed
 * fetch is left out of the answer, and the frame keeps its canonical URL.
 */
export async function serveAssetRequest(target: Window, urls: unknown): Promise<void> {
  if (!Array.isArray(urls)) return
  await Promise.race([originsKnown, new Promise((resolve) => setTimeout(resolve, ORIGINS_WAIT_MS))])
  const wanted = [...new Set(urls.filter((url): url is string => typeof url === 'string'))].slice(0, MAX_REQUEST_URLS)
  const answered = await Promise.all(
    wanted.map(async (url) => {
      const path = toSameOriginAssetPath(url)
      const blob = path ? await fetchAssetBlob(path) : null
      return blob ? { url, blob } : null
    }),
  )
  const assets = answered.filter((asset) => asset !== null)
  if (!assets.length) return
  try {
    target.postMessage({ type: 'doop:assets', assets }, '*')
  } catch {
    /* the frame went away while its assets were coming */
  }
}

/* ---- display-only previews ---- */

/**
 * `html` with every same-instance asset URL replaced by a `data:` URL, for a
 * `sandbox=""` preview (no scripts, no cookies). Resolves to `html` itself
 * when there is nothing to replace; an asset that cannot be read keeps its URL.
 */
export async function resolveAssetsToDataUrls(html: string): Promise<string> {
  await Promise.race([originsKnown, new Promise((resolve) => setTimeout(resolve, ORIGINS_WAIT_MS))])
  const urls = extractAssetUrls(html)
  if (!urls.length) return html
  const replacement = new Map<string, string>()
  await Promise.all(
    urls.map(async (url) => {
      const path = toSameOriginAssetPath(url)
      const data = path ? await assetDataUrl(path) : null
      if (data) replacement.set(url, data)
    }),
  )
  if (!replacement.size) return html
  return html.replace(new RegExp(ASSET_URL_PATTERN, 'g'), (match) => {
    const url = match.split(ENTITY_END)[0] ?? match
    const data = replacement.get(url)
    return data ? data + match.slice(url.length) : match
  })
}

/** Whether `html` names an asset a preview would have to resolve (cheap: no fetch). */
export function hasAssetUrls(html: string): boolean {
  return (
    html.includes('/a/') ||
    html.includes('/bg/') ||
    html.includes('/icons/iconify/') ||
    html.includes('/photos/pexels/')
  )
}

/** Test seam: forget what the module learned. */
export function resetFrameAssets(): void {
  origins = []
  resetOriginsGate()
  blobs.clear()
  blobSizes.clear()
  dataUrls.clear()
  cachedBytes = 0
}
