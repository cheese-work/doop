import { ASSET_URL_PATTERN } from './frameAssets'

/**
 * Runs in FRAME_BOOTSTRAP's closure, in the opaque-origin frame (CHE-13222).
 * The frame cannot load an asset of its instance itself (no cookies reach an
 * access proxy), so the page fetches it and posts the bytes; this points the
 * elements that name the asset at an object URL made here (a `blob:` URL is
 * valid in an opaque origin, and only in the document that made it).
 *
 * The document may hold `blob:` URLs, but nothing may leave it carrying one:
 * `canon()` turns them back into the canonical URL, and every message that
 * quotes the document (the saved HTML, an element's styles, its image) goes
 * through it. The HTML the page stores keeps the URL it was written with.
 */
export const FRAME_ASSET_RUNTIME = `
  var assetRe = new RegExp(${JSON.stringify(ASSET_URL_PATTERN)})
  var assetBlobs = {}   /* canonical URL -> object URL made in this document */
  var assetCanon = {}   /* object URL -> canonical URL */
  var assetAsked = {}   /* canonical URLs the page was asked for since the last render */
  var assetWanted = []
  var assetFlush = 0
  var assetPrune = 0

  /* a string as the page should see it: object URLs of ours back to canonical */
  function canon(text) {
    if (typeof text !== 'string' || text.indexOf('blob:') === -1) return text
    for (var blobUrl in assetCanon) {
      if (text.indexOf(blobUrl) !== -1) text = text.split(blobUrl).join(assetCanon[blobUrl])
    }
    return text
  }

  /* the object URL this document shows for a canonical asset URL; one not held yet is asked of the page */
  function showAssetUrl(url) {
    var shown = assetBlobs[url]
    if (shown) return shown
    if (!assetAsked[url]) {
      assetAsked[url] = true
      assetWanted.push(url)
      if (!assetFlush) assetFlush = setTimeout(flushAssetRequests, 0)
    }
    return url
  }

  function flushAssetRequests() {
    assetFlush = 0
    if (!assetWanted.length) return
    var urls = assetWanted
    assetWanted = []
    parent.postMessage({ type: 'doop:assets-request', urls: urls }, '*')
  }

  /* Only a whole URL is an asset: an attribute value, a srcset entry, a CSS url() token. A URL merely inside
     another (a query string) or a link's target is not touched. Mirrors rewriteAssetUrls in frameAssets.ts. */
  function assetWhole(value) {
    var url = value.trim()
    if (!url || !assetRe.test(url)) return value
    var shown = showAssetUrl(url)
    return shown === url ? value : value.replace(url, function () { return shown })
  }
  /* srcset as a browser reads it (see replaceInSrcset in frameAssets.ts): a comma inside a URL stays in it */
  function assetSpace(char) { return ' \\t\\n\\r\\f'.indexOf(char) !== -1 }
  function assetSrcset(value) {
    var out = '', at = 0
    while (at < value.length) {
      var end = at
      while (end < value.length && (assetSpace(value.charAt(end)) || value.charAt(end) === ',')) end++
      out += value.slice(at, end)
      at = end
      if (at >= value.length) break
      while (end < value.length && !assetSpace(value.charAt(end))) end++
      var run = value.slice(at, end)
      var commas = /,+$/.exec(run)
      var closing = commas ? commas[0] : ''
      out += assetWhole(run.slice(0, run.length - closing.length)) + closing
      at = end
      if (closing) continue
      var depth = 0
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
  function assetCss(css) {
    return css.replace(/url\\(\\s*(?:"([^"]*)"|'([^']*)'|([^)"'\\s][^)]*?))\\s*\\)/gi, function (token, dq, sq, bare) {
      var url = dq !== undefined ? dq : sq !== undefined ? sq : bare
      if (!assetRe.test(url)) return token
      var shown = showAssetUrl(url)
      if (shown === url) return token
      var quote = dq !== undefined ? '"' : sq !== undefined ? "'" : ''
      return 'url(' + quote + shown + quote + ')'
    })
  }

  function showAssetAttr(el, name, rewrite) {
    var value = el.getAttribute(name)
    if (value === null) return
    var shown = rewrite(value)
    if (shown !== value) el.setAttribute(name, shown)
  }

  function showAssetsOn(el) {
    var tag = el.nodeName.toUpperCase()
    if (tag === 'IMG' || tag === 'SOURCE') { showAssetAttr(el, 'src', assetWhole); showAssetAttr(el, 'srcset', assetSrcset) }
    else if (tag === 'VIDEO') showAssetAttr(el, 'poster', assetWhole)
    else if (tag === 'IMAGE') { showAssetAttr(el, 'href', assetWhole); showAssetAttr(el, 'xlink:href', assetWhole) }
    else if (tag === 'STYLE') {
      var css = el.textContent
      var shownCss = assetCss(css)
      if (shownCss !== css) el.textContent = shownCss
    }
    if (el.hasAttribute('style')) showAssetAttr(el, 'style', assetCss)
  }
  function showAssetsIn(root) {
    if (root.nodeType !== 1) return
    showAssetsOn(root)
    var all = root.querySelectorAll('*')
    for (var i = 0; i < all.length; i++) showAssetsOn(all[i])
  }

  /* what changed is all that is looked at: a design that animates styles mutates every frame */
  try {
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var r = records[i]
        if (r.type === 'attributes') showAssetsOn(r.target)
        else if (r.type === 'characterData') {
          var owner = r.target.parentNode
          if (owner && owner.nodeType === 1 && (owner.nodeName === 'STYLE' || owner.nodeName === 'style')) showAssetsOn(owner)
        } else for (var j = 0; j < r.addedNodes.length; j++) showAssetsIn(r.addedNodes[j])
      }
      scheduleAssetPrune()
    }).observe(document.documentElement, {
      attributes: true, attributeFilter: ['src', 'srcset', 'style', 'poster', 'href', 'xlink:href'],
      childList: true, subtree: true, characterData: true,
    })
  } catch (e) {}

  /* every render asks again for what failed before: the page keeps no failure */
  function renewAssetRequests() { assetAsked = {} }

  /* an object URL no element names any more is released */
  function scheduleAssetPrune() {
    if (assetPrune) return
    assetPrune = setTimeout(pruneAssets, 1500)
  }
  function pruneAssets() {
    assetPrune = 0
    var held = Object.keys(assetCanon)
    if (!held.length) return
    var text = document.documentElement.outerHTML
    for (var i = 0; i < held.length; i++) {
      if (text.indexOf(held[i]) !== -1) continue
      var canonical = assetCanon[held[i]]
      try { URL.revokeObjectURL(held[i]) } catch (e) {}
      delete assetCanon[held[i]]
      delete assetBlobs[canonical]
    }
  }
  addEventListener('pagehide', function () {
    for (var blobUrl in assetCanon) { try { URL.revokeObjectURL(blobUrl) } catch (e) {} }
    assetCanon = {}
    assetBlobs = {}
  })

  /* the page's answer: bytes for the URLs asked about */
  addEventListener('message', function (ev) {
    if (ev.source !== parent || !ev.data || ev.data.type !== 'doop:assets' || !Array.isArray(ev.data.assets)) return
    var fresh = false
    for (var i = 0; i < ev.data.assets.length; i++) {
      var asset = ev.data.assets[i]
      if (!asset || typeof asset.url !== 'string' || !(asset.blob instanceof Blob) || assetBlobs[asset.url]) continue
      try {
        var made = URL.createObjectURL(asset.blob)
        assetBlobs[asset.url] = made
        assetCanon[made] = asset.url
        fresh = true
      } catch (e) {}
    }
    if (fresh) { showAssetsIn(document.documentElement); scheduleAssetPrune() }
  })

  /* every attribute value and <style> text of a clone, passed through visit() */
  function eachAssetText(root, visit) {
    var all = root.querySelectorAll('*')
    for (var i = -1; i < all.length; i++) {
      var el = i < 0 ? root : all[i]
      for (var a = 0; a < el.attributes.length; a++) {
        var attr = el.attributes[a]
        var next = visit(attr.value)
        if (next !== attr.value) el.setAttribute(attr.name, next)
      }
      if ((el.nodeName === 'STYLE' || el.nodeName === 'style') && el.textContent.indexOf('blob:') !== -1) {
        var css = visit(el.textContent)
        if (css !== el.textContent) el.textContent = css
      }
    }
  }

  /* a clone of the document with every object URL of ours put back to the canonical URL it stands for */
  function restoreAssets(root) {
    if (!Object.keys(assetCanon).length) return
    eachAssetText(root, canon)
  }

  /* An image export is drawn by the page, which cannot reach an object URL of this document and may not reach the
     canonical host either: the bytes of each object URL the clone still names go in as data: URLs. A read that
     fails rejects, and the export falls back to the server's render. */
  function inlineAssets(root) {
    var used = {}
    eachAssetText(root, function (text) {
      if (text.indexOf('blob:') !== -1) for (var held in assetCanon) if (text.indexOf(held) !== -1) used[held] = true
      return text
    })
    var urls = Object.keys(used)
    return Promise.all(urls.map(function (url) {
      return fetch(url).then(function (res) { return res.blob() }).then(function (blob) {
        return new Promise(function (resolve, reject) {
          var reader = new FileReader()
          reader.onload = function () { resolve(reader.result) }
          reader.onerror = function () { reject(reader.error) }
          reader.readAsDataURL(blob)
        })
      })
    })).then(function (data) {
      eachAssetText(root, function (text) {
        for (var i = 0; i < urls.length; i++) if (text.indexOf(urls[i]) !== -1) text = text.split(urls[i]).join(data[i])
        return text
      })
    })
  }
`
