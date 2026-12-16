// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ASSET_URL_PATTERN,
  extractAssetUrls,
  fetchAssetBlob,
  resetFrameAssets,
  resolveAssetsToDataUrls,
  serveAssetRequest,
  setAssetOrigins,
  toSameOriginAssetPath,
} from '../src/lib/frameAssets'
import { sameInstanceOrigins } from '../shared/assetOrigins'

const TAILNET = 'https://c00.tail.ts.net:34443'
const PAGE = 'https://doop.example.dev'
const png = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })

beforeEach(() => {
  resetFrameAssets()
  setAssetOrigins([TAILNET, PAGE])
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sameInstanceOrigins', () => {
  it('lists BETTER_AUTH_URL and the trusted origins once, as origins', () => {
    expect(sameInstanceOrigins(`${TAILNET}/`, [PAGE, `${TAILNET}`, 'not a url', 'ftp://x.test'])).toEqual([
      TAILNET,
      PAGE,
    ])
  })
})

describe('toSameOriginAssetPath', () => {
  it('maps this instance’s asset URLs to a same-origin path', () => {
    expect(toSameOriginAssetPath(`${TAILNET}/a/abc.png`, [TAILNET], PAGE)).toBe('/a/abc.png')
    expect(toSameOriginAssetPath(`${PAGE}/bg/x-t.webp`, [], PAGE)).toBe('/bg/x-t.webp')
    expect(toSameOriginAssetPath('/icons/iconify/mdi/home.svg?color=%23fff', [], PAGE)).toBe(
      '/icons/iconify/mdi/home.svg?color=%23fff',
    )
    expect(toSameOriginAssetPath(`${TAILNET}/photos/pexels/1.jpeg?w=10&amp;h=20`, [TAILNET], PAGE)).toBe(
      '/photos/pexels/1.jpeg?w=10&h=20',
    )
  })

  it('leaves third parties, other paths and tricks alone', () => {
    expect(toSameOriginAssetPath('https://cdn.example/a/abc.png', [TAILNET], PAGE)).toBeNull()
    expect(toSameOriginAssetPath('//cdn.example/a/abc.png', [TAILNET], PAGE)).toBeNull()
    expect(toSameOriginAssetPath(`${TAILNET}/api/me`, [TAILNET], PAGE)).toBeNull()
    expect(toSameOriginAssetPath(`${TAILNET}/a/../api/me`, [TAILNET], PAGE)).toBeNull()
    expect(toSameOriginAssetPath('data:image/png;base64,AAAA', [TAILNET], PAGE)).toBeNull()
    expect(toSameOriginAssetPath('javascript:alert(1)//a/x', [TAILNET], PAGE)).toBeNull()
    expect(toSameOriginAssetPath(`${TAILNET}/a/abc.png`, [], PAGE)).toBeNull()
  })
})

describe('extractAssetUrls', () => {
  it('finds assets in img, srcset, style attributes and <style> rules, and skips third parties', () => {
    const html = `<img src="${TAILNET}/a/one.png">
      <img srcset="/a/two.png 1x, ${TAILNET}/a/three.png 2x" src="https://cdn.example/a/no.png">
      <div style="background:url(&quot;${TAILNET}/bg/b.webp&quot;)"></div>
      <style>@font-face{src:url('${PAGE}/a/f.woff2')} .x{background-image:url(/photos/pexels/9.jpeg?w=1&amp;h=2)}</style>
      <a href="https://cdn.example/x/a/nope.png">x</a>`
    expect(extractAssetUrls(html).sort()).toEqual(
      [
        `${TAILNET}/a/one.png`,
        '/a/two.png',
        `${TAILNET}/a/three.png`,
        `${TAILNET}/bg/b.webp`,
        `${PAGE}/a/f.woff2`,
        '/photos/pexels/9.jpeg?w=1&amp;h=2',
      ].sort(),
    )
  })

  it('shares one pattern with the frame runtime', () => {
    expect('url(/a/x.png)'.match(new RegExp(ASSET_URL_PATTERN))?.[0]).toBe('/a/x.png')
  })
})

describe('fetchAssetBlob', () => {
  it('fetches each path once, through the page’s own origin with its cookies', async () => {
    const fetchMock = vi.fn(async () => new Response(png()))
    vi.stubGlobal('fetch', fetchMock)
    const [one, two] = await Promise.all([fetchAssetBlob('/a/x.png'), fetchAssetBlob('/a/x.png')])
    expect(one?.size).toBe(4)
    expect(two).toBe(one)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('/a/x.png', { credentials: 'same-origin' })
  })

  it('gives null, not a rejection, for a refusal, a network error or a login page, and asks again later', async () => {
    const answers = [
      () => new Response('no', { status: 403 }),
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => new Response('<html>login</html>', { headers: { 'Content-Type': 'text/html' } }),
      () => new Response(png()),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answers.shift()!()),
    )
    expect(await fetchAssetBlob('/a/x.png')).toBeNull()
    expect(await fetchAssetBlob('/a/x.png')).toBeNull()
    expect(await fetchAssetBlob('/a/x.png')).toBeNull()
    expect((await fetchAssetBlob('/a/x.png'))?.size).toBe(4)
  })
})

describe('serveAssetRequest', () => {
  it('posts the bytes of this instance’s assets and nothing for third parties or failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => (path === '/a/gone.png' ? new Response('', { status: 404 }) : new Response(png()))),
    )
    const postMessage = vi.fn()
    await serveAssetRequest({ postMessage } as unknown as Window, [
      `${TAILNET}/a/ok.png`,
      `${TAILNET}/a/gone.png`,
      'https://cdn.example/a/third.png',
      42,
    ])
    expect(postMessage).toHaveBeenCalledTimes(1)
    const [message] = postMessage.mock.calls[0] as [{ type: string; assets: { url: string; blob: Blob }[] }]
    expect(message.type).toBe('doop:assets')
    expect(message.assets.map((asset) => asset.url)).toEqual([`${TAILNET}/a/ok.png`])
    expect(message.assets[0]?.blob.size).toBe(4)
  })

  it('stays silent when nothing could be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 403 })),
    )
    const postMessage = vi.fn()
    await serveAssetRequest({ postMessage } as unknown as Window, [`${TAILNET}/a/gone.png`])
    expect(postMessage).not.toHaveBeenCalled()
  })
})

describe('resolveAssetsToDataUrls', () => {
  it('swaps same-instance URLs for data: URLs and leaves the rest of the HTML as written', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(png())),
    )
    const html = `<img src="${TAILNET}/a/one.png"><img src="https://cdn.example/a/t.png"><div style="background:url(&quot;/bg/b.webp&quot;)"></div>`
    const out = await resolveAssetsToDataUrls(html)
    expect(out).toContain('<img src="data:image/png;base64,')
    expect(out).toContain('<img src="https://cdn.example/a/t.png">')
    expect(out).toContain('url(&quot;data:')
    expect(out).not.toContain(TAILNET)
  })

  it('returns the HTML untouched when there is nothing to fetch or a fetch fails', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 403 }))
    vi.stubGlobal('fetch', fetchMock)
    const plain = '<p>hi</p><img src="https://cdn.example/a/t.png">'
    expect(await resolveAssetsToDataUrls(plain)).toBe(plain)
    expect(fetchMock).not.toHaveBeenCalled()
    const broken = `<img src="${TAILNET}/a/one.png">`
    expect(await resolveAssetsToDataUrls(broken)).toBe(broken)
  })
})
