// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prefetchMounts } from '../src/lib/mountPrefetch'

const WASM = '0123456789abcdef0123.wasm'
const links = () => [...document.head.querySelectorAll('link[rel=prefetch]')].map((l) => l.getAttribute('href'))
let asked: string[] = []
let build = '1'

beforeEach(() => {
  asked = []
  vi.stubGlobal('fetch', async (input: string | URL) => {
    const path = new URL(String(input), location.origin).pathname
    asked.push(path)
    if (path.endsWith('/meta.json')) return Response.json({ buildId: build })
    if (path.endsWith('index.html')) return new Response('<script src="ui.js"></script><script src="main.js"></script>')
    if (path.endsWith('main.js')) return new Response(`load("${WASM}")`)
    if (path.endsWith('.js')) return new Response('')
    return new Response('', { status: 404 })
  })
  /* a prefetch link reports it is done as soon as it is added */
  const append = document.head.append.bind(document.head)
  vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
    append(...nodes)
    for (const node of nodes) queueMicrotask(() => (node as Node).dispatchEvent(new Event('load')))
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.head.innerHTML = ''
})

describe('RC-631 mount prefetch', () => {
  it('prefetches the wasm of every script index.html names, once per app and build', async () => {
    const urls = ['/api/mounts/apps/a/b/?screen=One', '/api/mounts/apps/a/b/?screen=Two']
    await prefetchMounts(urls)
    await prefetchMounts(urls)
    expect(links()).toEqual([`/api/mounts/apps/a/b/${WASM}`])
    build = '2'
    await prefetchMounts(urls)
    expect(links()).toHaveLength(2)
  })

  it('asks for nothing on an unsafe path or with data saving on', async () => {
    await prefetchMounts(['https://evil.example/api/mounts/x/', '/api/mounts/../admin/', '/api/frames/'])
    vi.stubGlobal('navigator', { connection: { saveData: true } })
    await prefetchMounts(['/api/mounts/apps/saver/b/'])
    expect(asked).toEqual([])
    expect(links()).toEqual([])
  })

  it('RC-645: asks again after a failed fetch, three times in all', async () => {
    const ok = globalThis.fetch
    let online = false
    vi.stubGlobal('fetch', async (input: string | URL) => {
      if (!online && String(input).endsWith('index.html')) return new Response('', { status: 500 })
      return ok(input)
    })
    await prefetchMounts(['/api/mounts/apps/flaky/b/'])
    online = true
    await prefetchMounts(['/api/mounts/apps/flaky/b/'])
    expect(links()).toEqual([`/api/mounts/apps/flaky/b/${WASM}`])

    online = false
    for (let i = 0; i < 5; i++) await prefetchMounts(['/api/mounts/apps/down/b/'])
    online = true
    await prefetchMounts(['/api/mounts/apps/down/b/'])
    expect(links()).toHaveLength(1)
  })

  it('stays quiet when the app cannot be read', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('offline')))
    await expect(prefetchMounts(['/api/mounts/apps/gone/b/'])).resolves.toBeUndefined()
    expect(links()).toEqual([])
  })
})
