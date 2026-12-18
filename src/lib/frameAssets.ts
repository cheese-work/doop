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
 * What a whole URL looks like when it names one of this instance's assets: an optional http(s) origin, then one of
 * the asset paths, and nothing after it but the asset's own path and query. It is tested against a whole attribute
 * value, `srcset` entry or CSS `url()` token, never searched for inside a longer string, so a third party's
 * `https://cdn.example/x.png?fallback=/a/photo.png` is not one. Shared with the frame runtime, which builds its own
 * RegExp from this source.
 */
export const ASSET_URL_PATTERN =
  '^(?:https?:\\/\\/[^\\s"\'()<>,\\/\\\\]+)?\\/(?:a|bg|icons\\/iconify|photos\\/pexels)\\/[^\\s"\'()<>,\\\\]+$'
const ASSET_URL = new RegExp(ASSET_URL_PATTERN)

/** the most bytes of fetched assets kept (blobs and the data: URLs made from them); the least recently used go first */
const MAX_CACHE_BYTES = 48 * 1024 * 1024
/** the most assets one request from a frame is served */
const MAX_REQUEST_URLS = 200

let origins: readonly string[] = []
let originsLoaded: Promise<void> | null = null

/** The origins the server reports for this instance (`shared/assetOrigins.ts`, `GET /api/asset-origins`). */
export function setAssetOrigins(next: readonly string[]): void {
  origins = next
  originsLoaded = Promise.resolve()
}

/**
 * Learn the instance's origins once: from the public `/api/asset-origins`, which a signed-in member, a share-link guest and
 * a page behind an access proxy all reach. A failure is not remembered, so the next ask tries again; until it
 * answers, the page's own origin and root-relative paths still match.
 */
function ensureOrigins(): Promise<void> {
  if (originsLoaded) return originsLoaded
  const loading: Promise<void> = fetchOrigins().then((learned) => {
    if (!learned && originsLoaded === loading) originsLoaded = null
  })
  originsLoaded = loading
  return loading
}

async function fetchOrigins(): Promise<boolean> {
  try {
    const res = await fetch('/api/asset-origins', { credentials: 'same-origin' })
    const body = res.ok ? ((await res.json()) as { assetOrigins?: unknown }) : null
    if (!Array.isArray(body?.assetOrigins)) return false
    origins = body.assetOrigins.filter((origin): origin is string => typeof origin === 'string')
    return true
  } catch {
    return false
  }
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
  const whole = url.trim()
  if (!page || !ASSET_URL.test(whole)) return null
  let parsed: URL
  try {
    parsed = new URL(whole, page)
  } catch {
    return null
  }
  if (parsed.origin !== page && !instanceOrigins.includes(parsed.origin)) return null
  const path = parsed.pathname + parsed.search
  return ASSET_PATH.test(path) ? path : null
}

/* ---- where a document names an asset ---- */

/** gives the replacement for an asset URL, or null to leave it as it is */
type Replace = (url: string) => string | null

function replaceWhole(value: string, replace: Replace): string {
  const url = value.trim()
  if (!url || !ASSET_URL.test(url)) return value
  const next = replace(url)
  return next === null ? value : value.replace(url, () => next)
}

const isSpace = (char: string) => ' \t\n\r\f'.includes(char)

/**
 * `srcset` as a browser reads it: a candidate is a URL (a run of non-space characters, so a comma inside it stays
 * part of it; only commas at its end close the candidate) and, when none closed it, descriptors up to the next comma
 * outside parentheses.
 */
function replaceInSrcset(value: string, replace: Replace): string {
  let out = ''
  let at = 0
  while (at < value.length) {
    let end = at
    while (end < value.length && (isSpace(value.charAt(end)) || value.charAt(end) === ',')) end++
    out += value.slice(at, end)
    at = end
    if (at >= value.length) break
    while (end < value.length && !isSpace(value.charAt(end))) end++
    const run = value.slice(at, end)
    const closing = /,+$/.exec(run)?.[0] ?? ''
    out += replaceWhole(run.slice(0, run.length - closing.length), replace) + closing
    at = end
    if (closing) continue
    let depth = 0
    while (end < value.length && !(value.charAt(end) === ',' && depth === 0)) {
      if (value.charAt(end) === '(') depth++
      else if (value.charAt(end) === ')') depth = Math.max(0, depth - 1)
      end++
    }
    out += value.slice(at, end)
    at = end
  }
  return out
}

const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s][^)]*?))\s*\)/gi

function replaceInCss(css: string, replace: Replace): string {
  return css.replace(CSS_URL, (token, double?: string, single?: string, bare?: string) => {
    const url = double ?? single ?? bare ?? ''
    const next = ASSET_URL.test(url) ? replace(url) : null
    if (next === null) return token
    const quote = double !== undefined ? '"' : single !== undefined ? "'" : ''
    return `url(${quote}${next}${quote})`
  })
}

/**
 * Rewrite the asset URLs a document really loads, and only those: an `img` or `source` `src` and `srcset`, a
 * `video` `poster`, an SVG `image` `href`, `url()` tokens in a `style` attribute or a `<style>` rule. A URL that
 * is merely inside another one (a query string, a link's target, text) is never matched.
 */
export function rewriteAssetUrls(root: Element, replace: Replace): void {
  const edit = (el: Element, name: string, rewrite: (value: string, replace: Replace) => string) => {
    const value = el.getAttribute(name)
    if (value === null) return
    const next = rewrite(value, replace)
    if (next !== value) el.setAttribute(name, next)
  }
  for (const el of [root, ...root.querySelectorAll('*')]) {
    const tag = el.nodeName.toUpperCase()
    if (tag === 'IMG' || tag === 'SOURCE') {
      edit(el, 'src', replaceWhole)
      edit(el, 'srcset', replaceInSrcset)
    } else if (tag === 'VIDEO') edit(el, 'poster', replaceWhole)
    else if (tag === 'IMAGE') {
      edit(el, 'href', replaceWhole)
      edit(el, 'xlink:href', replaceWhole)
    } else if (tag === 'STYLE') {
      const css = el.textContent ?? ''
      const next = replaceInCss(css, replace)
      if (next !== css) el.textContent = next
    }
    edit(el, 'style', replaceInCss)
  }
}

/** The distinct same-instance asset URLs a page of HTML loads, as written. */
export function extractAssetUrls(html: string, instanceOrigins: readonly string[] = origins): string[] {
  const found = new Set<string>()
  const doc = new DOMParser().parseFromString(html, 'text/html')
  rewriteAssetUrls(doc.documentElement, (url) => {
    if (toSameOriginAssetPath(url, instanceOrigins) !== null) found.add(url)
    return null
  })
  return [...found]
}

/* ---- the page's own fetches ---- */

/* The bytes by path. A Map keeps insertion order, and an entry moves to the end when it settles or is used, so the
   front is the least recently used. `sizes` holds what each settled entry costs (its blob, and the data: URL made
   from it); only settled entries count, and the total never stays above MAX_CACHE_BYTES. */
const blobs = new Map<string, Promise<Blob | null>>()
const dataUrls = new Map<string, Promise<string | null>>()
const sizes = new Map<string, number>()
let cachedBytes = 0

function evict(path: string): void {
  blobs.delete(path)
  dataUrls.delete(path)
  cachedBytes -= sizes.get(path) ?? 0
  sizes.delete(path)
}

/** Charge `bytes` more to a settled path and drop the least recently used others until the budget holds again;
 *  a path that alone is over it is not kept. */
function charge(path: string, bytes: number): void {
  const total = (sizes.get(path) ?? 0) + bytes
  sizes.set(path, total)
  cachedBytes += bytes
  if (total > MAX_CACHE_BYTES) return evict(path)
  for (const other of blobs.keys()) {
    if (cachedBytes <= MAX_CACHE_BYTES) break
    if (other !== path && sizes.has(other)) evict(other)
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
      if (!blob)
        blobs.delete(path) // a failure is tried again on the next ask
      else {
        /* it settled now: it is the most recently used, whenever it was asked for */
        blobs.delete(path)
        blobs.set(path, pending)
        charge(path, blob.size)
      }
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
  if (dataUrls.get(path) !== made) return url // evicted meanwhile
  if (!url || !sizes.has(path)) dataUrls.delete(path)
  else charge(path, url.length)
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
  await ensureOrigins()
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
  await ensureOrigins()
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
  const doc = new DOMParser().parseFromString(html, 'text/html')
  rewriteAssetUrls(doc.documentElement, (url) => replacement.get(url) ?? null)
  return (/^\s*<!doctype/i.test(html) ? '<!doctype html>' : '') + doc.documentElement.outerHTML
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
/** Bytes the cache holds (a test seam). */
export function cachedAssetBytes(): number {
  return cachedBytes
}

export function resetFrameAssets(): void {
  origins = []
  originsLoaded = null
  blobs.clear()
  dataUrls.clear()
  sizes.clear()
  cachedBytes = 0
}
