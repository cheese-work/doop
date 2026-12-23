import { ASSET_URL_PATTERN } from '../lib/frameAssets'

/* Instance assets in the opaque-origin frame (CHE-13222). The frame cannot
   load an asset of its instance itself (no cookies reach an access proxy),
   so the page fetches it and posts the bytes; this points the elements that
   name the asset at an object URL made here (a `blob:` URL is valid in an
   opaque origin, and only in the document that made it).

   The document may hold `blob:` URLs, but nothing may leave it carrying one:
   `canon()` turns them back into the canonical URL, and every message that
   quotes the document (the saved HTML, an element's styles, its image) goes
   through it. The HTML the page stores keeps the URL it was written with. */

const assetRe = new RegExp(ASSET_URL_PATTERN)
/** canonical URL -> object URL made in this document */
let assetBlobs: Record<string, string> = {}
/** object URL -> canonical URL */
let assetCanon: Record<string, string> = {}
/** canonical URLs the page was asked for since the last render */
let assetAsked: Record<string, boolean> = {}
let assetWanted: string[] = []
let assetFlush = 0
let assetPrune = 0

/** a string as the page should see it: object URLs of ours back to canonical */
export function canon<T>(text: T): T {
  if (typeof text !== 'string' || !text.includes('blob:')) return text
  let out: string = text
  for (const blobUrl in assetCanon) {
    if (out.includes(blobUrl)) out = out.split(blobUrl).join(assetCanon[blobUrl]!)
  }
  return out as T
}

/* the object URL this document shows for a canonical asset URL; one not held yet is asked of the page */
function showAssetUrl(url: string): string {
  const shown = assetBlobs[url]
  if (shown) return shown
  if (!assetAsked[url]) {
    assetAsked[url] = true
    assetWanted.push(url)
    if (!assetFlush) assetFlush = setTimeout(flushAssetRequests, 0) as unknown as number
  }
  return url
}

function flushAssetRequests(): void {
  assetFlush = 0
  if (!assetWanted.length) return
  const urls = assetWanted
  assetWanted = []
  parent.postMessage({ type: 'doop:assets-request', urls }, '*')
}

/* Only a whole URL is an asset: an attribute value, a srcset entry, a CSS url() token. A URL merely inside
   another (a query string) or a link's target is not touched. Mirrors rewriteAssetUrls in frameAssets.ts. */
function assetWhole(value: string): string {
  const url = value.trim()
  if (!url || !assetRe.test(url)) return value
  const shown = showAssetUrl(url)
  return shown === url ? value : value.replace(url, () => shown)
}

/* srcset as a browser reads it (see replaceInSrcset in frameAssets.ts): a comma inside a URL stays in it */
const assetSpace = (char: string) => ' \t\n\r\f'.includes(char)
function assetSrcset(value: string): string {
  let out = ''
  let at = 0
  while (at < value.length) {
    let end = at
    while (end < value.length && (assetSpace(value.charAt(end)) || value.charAt(end) === ',')) end++
    out += value.slice(at, end)
    at = end
    if (at >= value.length) break
    while (end < value.length && !assetSpace(value.charAt(end))) end++
    const run = value.slice(at, end)
    const commas = /,+$/.exec(run)
    const closing = commas ? commas[0] : ''
    out += assetWhole(run.slice(0, run.length - closing.length)) + closing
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

function assetCss(css: string): string {
  return css.replace(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s][^)]*?))\s*\)/gi,
    (token, dq?: string, sq?: string, bare?: string) => {
      const url = dq ?? sq ?? bare ?? ''
      if (!assetRe.test(url)) return token
      const shown = showAssetUrl(url)
      if (shown === url) return token
      const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : ''
      return 'url(' + quote + shown + quote + ')'
    },
  )
}

function showAssetAttr(el: Element, name: string, rewrite: (value: string) => string): void {
  const value = el.getAttribute(name)
  if (value === null) return
  const shown = rewrite(value)
  if (shown !== value) el.setAttribute(name, shown)
}

function showAssetsOn(el: Element): void {
  const tag = el.nodeName.toUpperCase()
  if (tag === 'IMG' || tag === 'SOURCE') {
    showAssetAttr(el, 'src', assetWhole)
    showAssetAttr(el, 'srcset', assetSrcset)
  } else if (tag === 'VIDEO') showAssetAttr(el, 'poster', assetWhole)
  else if (tag === 'IMAGE') {
    showAssetAttr(el, 'href', assetWhole)
    showAssetAttr(el, 'xlink:href', assetWhole)
  } else if (tag === 'STYLE') {
    const css = el.textContent ?? ''
    const shownCss = assetCss(css)
    if (shownCss !== css) el.textContent = shownCss
  }
  if (el.hasAttribute('style')) showAssetAttr(el, 'style', assetCss)
}

function showAssetsIn(root: Node): void {
  if (root.nodeType !== 1) return
  const el = root as Element
  showAssetsOn(el)
  const all = el.querySelectorAll('*')
  for (let i = 0; i < all.length; i++) showAssetsOn(all[i]!)
}

/** every render asks again for what failed before: the page keeps no failure */
export function renewAssetRequests(): void {
  assetAsked = {}
}

/* an object URL no element names any more is released */
function scheduleAssetPrune(): void {
  if (assetPrune) return
  assetPrune = setTimeout(pruneAssets, 1500) as unknown as number
}

function pruneAssets(): void {
  assetPrune = 0
  const held = Object.keys(assetCanon)
  if (!held.length) return
  const text = document.documentElement.outerHTML
  for (const blobUrl of held) {
    if (text.includes(blobUrl)) continue
    const canonical = assetCanon[blobUrl]!
    try {
      URL.revokeObjectURL(blobUrl)
    } catch {
      /* already gone */
    }
    delete assetCanon[blobUrl]
    delete assetBlobs[canonical]
  }
}

/** Set up the asset watch: first, so the elements a render or a design script adds are seen from the start. */
export function installAssets(): void {
  /* what changed is all that is looked at: a design that animates styles mutates every frame */
  try {
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') showAssetsOn(r.target as Element)
        else if (r.type === 'characterData') {
          const owner = r.target.parentNode
          if (owner && owner.nodeType === 1 && owner.nodeName.toUpperCase() === 'STYLE') showAssetsOn(owner as Element)
        } else for (let j = 0; j < r.addedNodes.length; j++) showAssetsIn(r.addedNodes[j]!)
      }
      scheduleAssetPrune()
    }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['src', 'srcset', 'style', 'poster', 'href', 'xlink:href'],
      childList: true,
      subtree: true,
      characterData: true,
    })
  } catch {
    /* no observer: assets keep their canonical URLs */
  }
  addEventListener('pagehide', () => {
    for (const blobUrl in assetCanon) {
      try {
        URL.revokeObjectURL(blobUrl)
      } catch {
        /* already gone */
      }
    }
    assetCanon = {}
    assetBlobs = {}
  })
  /* the page's answer: bytes for the URLs asked about */
  addEventListener('message', (ev) => {
    const data = ev.data as { type?: unknown; assets?: unknown } | null
    if (ev.source !== parent || !data || data.type !== 'doop:assets' || !Array.isArray(data.assets)) return
    let fresh = false
    for (const asset of data.assets as { url?: unknown; blob?: unknown }[]) {
      if (!asset || typeof asset.url !== 'string' || !(asset.blob instanceof Blob) || assetBlobs[asset.url]) continue
      try {
        const made = URL.createObjectURL(asset.blob)
        assetBlobs[asset.url] = made
        assetCanon[made] = asset.url
        fresh = true
      } catch {
        /* not made: the canonical URL stays */
      }
    }
    if (fresh) {
      showAssetsIn(document.documentElement)
      scheduleAssetPrune()
    }
  })
}

/* every attribute value and <style> text of a clone, passed through visit() */
function eachAssetText(root: Element, visit: (text: string) => string): void {
  const all = root.querySelectorAll('*')
  for (let i = -1; i < all.length; i++) {
    const el = i < 0 ? root : all[i]!
    for (let a = 0; a < el.attributes.length; a++) {
      const attr = el.attributes[a]!
      const next = visit(attr.value)
      if (next !== attr.value) el.setAttribute(attr.name, next)
    }
    const text = el.textContent ?? ''
    if (el.nodeName.toUpperCase() === 'STYLE' && text.includes('blob:')) {
      const css = visit(text)
      if (css !== text) el.textContent = css
    }
  }
}

/** a clone of the document with every object URL of ours put back to the canonical URL it stands for */
export function restoreAssets(root: Element): void {
  if (!Object.keys(assetCanon).length) return
  eachAssetText(root, canon)
}

/** An image export is drawn by the page, which cannot reach an object URL of this document and may not reach the
 *  canonical host either: the bytes of each object URL the clone still names go in as data: URLs. A read that
 *  fails rejects, and the export falls back to the server's render. */
export function inlineAssets(root: Element): Promise<void> {
  const used: Record<string, boolean> = {}
  eachAssetText(root, (text) => {
    if (text.includes('blob:')) for (const held in assetCanon) if (text.includes(held)) used[held] = true
    return text
  })
  const urls = Object.keys(used)
  return Promise.all(
    urls.map((url) =>
      fetch(url)
        .then((res) => res.blob())
        .then(
          (blob) =>
            new Promise<string>((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve(reader.result as string)
              reader.onerror = () => reject(reader.error ?? new Error('read failed'))
              reader.readAsDataURL(blob)
            }),
        ),
    ),
  ).then((data) => {
    eachAssetText(root, (text) => {
      let out = text
      for (let i = 0; i < urls.length; i++) if (out.includes(urls[i]!)) out = out.split(urls[i]!).join(data[i]!)
      return out
    })
  })
}
