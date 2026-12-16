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
  var assetRe = new RegExp(${JSON.stringify(ASSET_URL_PATTERN)}, 'g')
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

  /* a string as this document shows it: canonical asset URLs we hold bytes for become object URLs;
     the ones we do not are queued to ask the page for */
  function showAssets(text) {
    if (typeof text !== 'string' || text.indexOf('/') === -1) return text
    return text.replace(assetRe, function (url) {
      var shown = assetBlobs[url]
      if (shown) return shown
      if (!assetAsked[url]) {
        assetAsked[url] = true
        assetWanted.push(url)
        if (!assetFlush) assetFlush = setTimeout(flushAssetRequests, 0)
      }
      return url
    })
  }

  function flushAssetRequests() {
    assetFlush = 0
    if (!assetWanted.length) return
    var urls = assetWanted
    assetWanted = []
    parent.postMessage({ type: 'doop:assets-request', urls: urls }, '*')
  }

  function showAssetAttr(el, name) {
    var value = el.getAttribute(name)
    if (value === null) return
    var shown = showAssets(value)
    if (shown !== value) el.setAttribute(name, shown)
  }

  var ASSET_ATTRS = { IMG: ['src', 'srcset'], SOURCE: ['src', 'srcset'], VIDEO: ['poster'], IMAGE: ['href', 'xlink:href'], image: ['href', 'xlink:href'] }
  function showAssetsOn(el) {
    var attrs = ASSET_ATTRS[el.nodeName]
    if (attrs) for (var i = 0; i < attrs.length; i++) showAssetAttr(el, attrs[i])
    if (el.hasAttribute('style')) showAssetAttr(el, 'style')
    if (el.nodeName === 'STYLE' || el.nodeName === 'style') {
      var css = el.textContent
      var shownCss = showAssets(css)
      if (shownCss !== css) el.textContent = shownCss
    }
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

  /* a clone of the document with every object URL of ours put back to the canonical URL it stands for */
  function restoreAssets(root) {
    if (!Object.keys(assetCanon).length) return
    var all = root.querySelectorAll('*')
    for (var i = -1; i < all.length; i++) {
      var el = i < 0 ? root : all[i]
      for (var a = 0; a < el.attributes.length; a++) {
        var attr = el.attributes[a]
        var restored = canon(attr.value)
        if (restored !== attr.value) el.setAttribute(attr.name, restored)
      }
      if ((el.nodeName === 'STYLE' || el.nodeName === 'style') && el.textContent.indexOf('blob:') !== -1) el.textContent = canon(el.textContent)
    }
  }
`
