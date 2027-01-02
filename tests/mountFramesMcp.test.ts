import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas } from '../shared/types.ts'

/**
 * `list_mounted_apps` and `upsert_mount_frame` (CHE-12926) over MCP. The real store and actions run; only
 * persistence is mocked, and the mount upstream is a local HTTP server.
 */
vi.mock('../server/db/persist.ts', () => ({
  appendPageAuthor: () => {},
  inheritedAuthors: () => [],
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
  saveCanvas: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveFrameVersion: () => {},
  deleteFrame: () => {},
  listFrameVersions: async () => [],
}))
vi.mock('../server/resident.ts', () => ({ onFeedback: () => {} }))
vi.mock('../server/distill.ts', () => ({ onDecision: () => {} }))

const actions = await import('../server/actions.ts')
const { buildMcpServer } = await import('../server/mcp.ts')
const { store } = await import('../server/store.ts')
const { reloadEnv } = await import('../server/env.ts')
const { detectMountUrl } = await import('../src/lib/neutralMountBridge.ts')

const OWNER = 'owner-1'
const MOUNT = '/api/mounts/apps/shop/design-cart/'

beforeEach(() => {
  const canvas: Canvas = {
    id: 'c1',
    name: 'Mounts',
    ownerId: OWNER,
    createdAt: 0,
    updatedAt: 0,
    pages: [
      { id: 'p1', name: 'Page 1' },
      { id: 'p2', name: 'Page 2' },
    ],
    frames: [],
  }
  store.init([canvas])
  actions.wire(
    () => {},
    () => {},
  )
})

let upstream: Server | undefined
let answer: { status: number; body: unknown; headers?: Record<string, string> } = { status: 200, body: [] }
let hits: string[] = []
/** per-path answers, checked before `answer`; the mount's `meta.json` lives here (CHE-13350) */
let routes: Record<string, { status: number; body: unknown }> = {}
async function startUpstream(): Promise<string> {
  hits = []
  upstream = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`)
    const hit = routes[req.url ?? ''] ?? answer
    res.writeHead(hit.status, { 'Content-Type': 'application/json', ...(hit === answer ? answer.headers : {}) })
    res.end(typeof hit.body === 'string' ? hit.body : JSON.stringify(hit.body))
  })
  await new Promise<void>((r) => upstream!.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
}
async function configure(url: string) {
  vi.stubEnv('MOUNT_UPSTREAM_URL', url)
  reloadEnv()
}

afterEach(async () => {
  vi.unstubAllEnvs()
  reloadEnv()
  vi.restoreAllMocks()
  await new Promise<void>((r) => (upstream ? upstream.close(() => r()) : r()))
  upstream = undefined
  answer = { status: 200, body: [] }
  routes = {}
})

async function connect() {
  const server = buildMcpServer('Test Owner', OWNER)
  const client = new Client({ name: 'mount-frames-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return {
    client,
    close: async () => {
      await client.close()
      await server.close()
    },
  }
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  identity: Record<string, unknown> = { agent_name: 'Claude' },
) {
  const result = (await client.callTool({ name, arguments: { ...identity, ...args } })) as unknown as {
    content: Array<{ type: string; text?: string }>
    isError?: boolean
  }
  const raw = result.content.map((b) => b.text ?? '').join('\n')
  let parsed: unknown = raw
  try {
    parsed = JSON.parse(raw)
  } catch {
    /* error text */
  }
  return { raw, parsed: parsed as Record<string, unknown>, isError: !!result.isError }
}

describe('list_mounted_apps', () => {
  it('is a read-only tool with no required input', async () => {
    const { client, close } = await connect()
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name === 'list_mounted_apps')
      expect(tool?.annotations?.readOnlyHint).toBe(true)
      expect((tool!.inputSchema as { required?: string[] }).required ?? []).toEqual([])
    } finally {
      await close()
    }
  })

  it('returns the published { app, branch, mountUrl, updatedAt, screens } entries from the upstream index', async () => {
    const base = await startUpstream()
    answer = {
      status: 200,
      body: [
        { app: 'shop', branch: 'design-cart', updatedAt: '2026-12-15T01:00:00Z', screens: ['Cart', 'ShortDrama'] },
        { app: 'shop', branch: 'main' },
      ],
    }
    routes = { '/apps/shop/main/meta.json': { status: 200, body: { screens: ['Home'], sha: 'abc123' } } }
    await configure(base)
    const { client, close } = await connect()
    try {
      const r = await call(client, 'list_mounted_apps', {})
      expect(r.isError).toBe(false)
      expect(r.parsed).toEqual({
        ok: true,
        apps: [
          {
            app: 'shop',
            branch: 'design-cart',
            mountUrl: MOUNT,
            updatedAt: '2026-12-15T01:00:00Z',
            screens: ['Cart', 'ShortDrama'],
            repository: 'unknown',
            branchName: 'unknown',
          },
          {
            app: 'shop',
            branch: 'main',
            mountUrl: '/api/mounts/apps/shop/main/',
            updatedAt: null,
            screens: ['Home'],
            sha: 'abc123',
            repository: 'unknown',
            branchName: 'unknown',
          },
        ],
      })
      // only the build the index lists without screens is asked for its own meta.json
      expect(hits).toEqual(['GET /apps/index.json', 'GET /apps/shop/main/meta.json'])
    } finally {
      await close()
    }
  })

  it('says so when nothing is published', async () => {
    await configure(await startUpstream())
    answer = { status: 200, body: [] }
    const { client, close } = await connect()
    try {
      const r = await call(client, 'list_mounted_apps', {})
      expect(r.isError).toBe(false)
      expect(r.parsed).toMatchObject({ ok: true, apps: [] })
      expect(String(r.parsed.note)).toMatch(/nothing is published/i)
    } finally {
      await close()
    }
  })

  it('is an error when MOUNT_UPSTREAM_URL is unset, with zero upstream calls', async () => {
    const base = await startUpstream()
    vi.stubEnv('MOUNT_UPSTREAM_URL', '')
    reloadEnv()
    const { client, close } = await connect()
    try {
      const r = await call(client, 'list_mounted_apps', {})
      expect(r.isError).toBe(true)
      expect(r.raw).toContain('MOUNT_UPSTREAM_URL')
      expect(hits).toEqual([])
      expect(base).toBeTruthy()
    } finally {
      await close()
    }
  })

  it.each([
    ['a 502', { status: 502, body: { error: 'down' } }, /HTTP 502/],
    ['a 404', { status: 404, body: { error: 'nope' } }, /HTTP 404/],
    ['a body that is not JSON', { status: 200, body: 'not json' }, /not valid JSON|index/i],
    ['a redirect', { status: 302, body: '', headers: { Location: 'http://169.254.169.254/' } }, /redirect/i],
  ])('is an error, not an empty list, on %s', async (_label, scripted, message) => {
    await configure(await startUpstream())
    answer = scripted
    const { client, close } = await connect()
    try {
      const r = await call(client, 'list_mounted_apps', {})
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(message)
    } finally {
      await close()
    }
  })

  it('is an error when the upstream cannot be reached', async () => {
    await configure('http://127.0.0.1:1')
    const { client, close } = await connect()
    try {
      const r = await call(client, 'list_mounted_apps', {})
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(/could not be reached/)
    } finally {
      await close()
    }
  })
})

describe('upsert_mount_frame', () => {
  beforeEach(async () => {
    const base = await startUpstream()
    routes = {
      '/apps/index.json': {
        status: 200,
        body: [
          { app: 'shop', branch: 'design-cart', screens: ['Cart', 'Cart Page', 'ShortDrama'] },
          { app: 'shop', branch: 'main' },
        ],
      },
      '/apps/shop/design-cart/meta.json': {
        status: 200,
        body: { screens: ['Cart', 'Cart Page', 'ShortDrama', '"><script>alert(1)</script>'] },
      },
      '/apps/shop/main/meta.json': { status: 200, body: {} },
      '/shop/meta.json': { status: 200, body: {} },
    }
    answer = { status: 404, body: { error: 'not_found' } }
    await configure(base)
  })

  it('is not idempotent and says it replaces a frame’s HTML; agent_name is optional', async () => {
    const { client, close } = await connect()
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name === 'upsert_mount_frame')!
      expect(tool.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: false, destructiveHint: true })
      expect(new Set((tool.inputSchema as { required?: string[] }).required)).toEqual(
        new Set(['canvasId', 'title', 'mountUrl']),
      )
    } finally {
      await close()
    }
  })

  it('guards inserts and cross-page moves and reports coverage for the published build', async () => {
    routes['/apps/shop/design-cart/meta.json'] = {
      status: 200,
      body: { screens: ['Cart', 'Cart_de', 'CartEmpty'], views: ['411.en', '320.de'] },
    }
    const { client, close } = await connect()
    const insert = (screen: string, pageId: string, extra = {}) =>
      call(client, 'upsert_mount_frame', { canvasId: 'c1', pageId, title: screen, mountUrl: MOUNT, screen, ...extra })
    try {
      const first = await insert('Cart', 'p1')
      expect(first.isError).toBe(false)
      const small = await insert('Cart', 'p1', { width: 320, mountUrl: MOUNT + '?view=320.de' })
      expect(small.isError).toBe(true)
      expect(small.raw).toContain('Preview variants')
      const german = await insert('Cart_de', 'p1')
      expect(german.isError).toBe(true)
      expect(german.raw).toContain('Preview variants')

      const other = await insert('Cart_de', 'p2')
      expect(other.isError).toBe(false)
      const otherFrame = store.getCanvas('c1')!.frames.find((f) => f.pageId === 'p2')!
      const moved = await call(client, 'update_frame', { frame_id: otherFrame.id, pageId: 'p1', x: 1500 })
      expect(moved.isError).toBe(true)
      expect(moved.raw).toContain('Preview variants')
      expect(store.getFrame(otherFrame.id)?.pageId).toBe('p2')

      const inventory = await call(client, 'list_mounted_apps', { canvasId: 'c1', pageId: 'p1', mountUrl: MOUNT })
      expect(inventory.parsed).toMatchObject({
        coverage: {
          statesWithoutFrames: ['CartEmpty'],
          views: ['411.en', '320.de'],
          variantsWithoutFrames: [{ screen: 'CartEmpty', views: ['411.en', '320.de'] }],
        },
      })
    } finally {
      await close()
    }
  })

  it('works with only { canvasId, title, mountUrl }', async () => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Cart', mountUrl: MOUNT }, {})
      expect(r.isError).toBe(false)
      expect(store.getCanvas('c1')!.frames).toHaveLength(1)
    } finally {
      await close()
    }
  })

  it('accepts an apostrophe in the screen name, percent-encoded', async () => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'Picks',
        mountUrl: '/api/mounts/shop/',
        screen: "Today's picks (new)!*",
      })
      expect(r.isError).toBe(false)
      const html = store.getCanvas('c1')!.frames[0]!.html
      expect(detectMountUrl(html)).toBe('/api/mounts/shop/?screen=Today%27s%20picks%20%28new%29%21%2A')
      expect(html).not.toContain("'")
    } finally {
      await close()
    }
  })

  it('keeps the doop-mount comment beside the meta marker the canvas reads', async () => {
    const { client, close } = await connect()
    try {
      await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Cart', mountUrl: MOUNT })
      const html = store.getCanvas('c1')!.frames[0]!.html
      expect(html).toContain(`<!-- doop-mount url="${MOUNT}" -->`)
      expect(html).toContain(`<meta name="doop-extension-mount" content="${MOUNT}">`)
    } finally {
      await close()
    }
  })

  it('creates a frame whose HTML the canvas detects as a mount, on the page asked for, at the phone default size', async () => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        pageId: 'p2',
        title: 'Cart',
        mountUrl: MOUNT,
      })
      expect(r.isError).toBe(false)
      const frame = store.getCanvas('c1')!.frames[0]!
      expect(frame).toMatchObject({ name: 'Cart', pageId: 'p2', width: 390, height: 844 })
      expect(frame.html).toBe(
        `<!doctype html><!-- doop-mount url="${MOUNT}" --><html><head><meta name="doop-extension-mount" content="${MOUNT}"></head><body></body></html>`,
      )
      expect(detectMountUrl(frame.html)).toBe(MOUNT)
      expect(r.parsed).toMatchObject({ ok: true, created: true, frame: { id: frame.id, name: 'Cart' } })
    } finally {
      await close()
    }
  })

  it('puts the screen in the mount url and takes size and position as given', async () => {
    const { client, close } = await connect()
    try {
      await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'Cart',
        mountUrl: MOUNT,
        screen: 'Cart Page',
        width: 412,
        height: 900,
        x: 40,
        y: 60,
      })
      const frame = store.getCanvas('c1')!.frames[0]!
      expect(frame).toMatchObject({ x: 40, y: 60, width: 412, height: 900 })
      expect(detectMountUrl(frame.html)).toBe(`${MOUNT}?screen=Cart%20Page`)
    } finally {
      await close()
    }
  })

  it('updates the frame it is given, keeping its id, and retitles, changes its screen and resizes it', async () => {
    const { client, close } = await connect()
    try {
      const created = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'Cart',
        mountUrl: '/api/mounts/apps/shop/main/',
      })
      const id = (created.parsed.frame as { id: string }).id
      const r = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        frameId: id,
        title: 'Cart v2',
        mountUrl: '/api/mounts/apps/shop/main/',
        screen: 'checkout',
        width: 412,
      })
      expect(r.isError).toBe(false)
      expect(r.parsed).toMatchObject({ ok: true, created: false, frame: { id } })
      const frames = store.getCanvas('c1')!.frames
      expect(frames).toHaveLength(1)
      expect(frames[0]).toMatchObject({ id, name: 'Cart v2', width: 412, height: 844 })
      expect(detectMountUrl(frames[0]!.html)).toBe('/api/mounts/apps/shop/main/?screen=checkout')
    } finally {
      await close()
    }
  })

  it('refuses a frameId from another canvas or that does not exist', async () => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        frameId: 'nope',
        title: 'Cart',
        mountUrl: MOUNT,
      })
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(/nope/)
      expect(store.getCanvas('c1')!.frames).toHaveLength(0)
    } finally {
      await close()
    }
  })

  it('refuses a canvas this account cannot write', async () => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', { canvasId: 'missing', title: 'x', mountUrl: MOUNT })
      expect(r.isError).toBe(true)
    } finally {
      await close()
    }
  })

  it.each([
    'https://evil.test/api/mounts/apps/a/b/',
    '//evil.test/x',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '/api/other/x',
    '/api/mounts/../../etc/passwd',
    '/api/mounts/apps/a/b/"><script>alert(1)</script>',
    "/api/mounts/apps/a/b/' onload='alert(1)",
    '/api/mounts/apps/a/b/ onload=alert(1)',
  ])('refuses the mount url %j and writes nothing', async (mountUrl) => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Bad', mountUrl })
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(/mountUrl/)
      expect(store.getCanvas('c1')!.frames).toHaveLength(0)
    } finally {
      await close()
    }
  })

  it('refuses a markup-bearing screen as data, never as HTML: it is percent-encoded into the url', async () => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'x',
        mountUrl: MOUNT,
        screen: '"><script>alert(1)</script>',
      })
      expect(r.isError).toBe(false)
      const html = store.getCanvas('c1')!.frames[0]!.html
      expect(html).not.toMatch(/<script/i)
      expect(html.match(/</g)).toHaveLength(html.match(/<\/?(html|head|body|meta)\b|<!doctype|<!--/gi)!.length)
    } finally {
      await close()
    }
  })

  it('probes the mount’s meta.json on the upstream before writing the frame', async () => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Cart', mountUrl: MOUNT })
      expect(r.isError).toBe(false)
      expect(hits).toEqual(['GET /apps/shop/design-cart/meta.json'])
    } finally {
      await close()
    }
  })

  it('fails closed on a mount the host answers 404 for: no frame, and the error lists the published mounts and screens', async () => {
    answer = {
      status: 404,
      body: { error: 'not_found' },
    }
    routes['/apps/index.json'] = {
      status: 200,
      body: [{ app: 'shop', branch: 'design-cart', screens: ['Cart', 'ShortDrama'] }],
    }
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'Daily',
        mountUrl: '/api/mounts/apps/demo-app/design-daily/',
        screen: 'DailyCheckin',
      })
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(/not published/)
      expect(r.raw).toContain('HTTP 404')
      expect(r.raw).toContain(MOUNT)
      expect(r.raw).toContain('ShortDrama')
      expect(store.getCanvas('c1')!.frames).toHaveLength(0)
    } finally {
      await close()
    }
  })

  it('fails closed, without touching the frame, when the update points at a mount that is not published', async () => {
    const { client, close } = await connect()
    try {
      const created = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Cart', mountUrl: MOUNT })
      const id = (created.parsed.frame as { id: string }).id
      const r = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        frameId: id,
        title: 'Gone',
        mountUrl: '/api/mounts/apps/shop/deleted/',
      })
      expect(r.isError).toBe(true)
      const frame = store.getCanvas('c1')!.frames[0]!
      expect(frame.name).toBe('Cart')
      expect(detectMountUrl(frame.html)).toBe(MOUNT)
    } finally {
      await close()
    }
  })

  it('fails closed when the mount host cannot be reached', async () => {
    await configure('http://127.0.0.1:1')
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Cart', mountUrl: MOUNT })
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(/could not be reached/)
      expect(store.getCanvas('c1')!.frames).toHaveLength(0)
    } finally {
      await close()
    }
  })

  it('fails closed when meta.json cannot be read but the index can: the error still lists what is published', async () => {
    routes['/apps/shop/design-cart/meta.json'] = { status: 500, body: { error: 'boom' } }
    routes['/apps/index.json'] = {
      status: 200,
      body: [{ app: 'shop', branch: 'main', screens: ['Home'] }],
    }
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Cart', mountUrl: MOUNT })
      expect(r.isError).toBe(true)
      expect(r.raw).toContain('HTTP 500')
      expect(r.raw).toContain('/api/mounts/apps/shop/main/')
      expect(r.raw).toContain('Home')
      expect(store.getCanvas('c1')!.frames).toHaveLength(0)
    } finally {
      await close()
    }
  })

  it('tells the caller to retry list_mounted_apps when neither the mount nor the index can be read', async () => {
    await configure('http://127.0.0.1:1')
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Cart', mountUrl: MOUNT })
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(/could not be reached/)
      expect(r.raw).toContain('list_mounted_apps')
      expect(store.getCanvas('c1')!.frames).toHaveLength(0)
    } finally {
      await close()
    }
  })

  it('fails closed when MOUNT_UPSTREAM_URL is unset, with zero upstream calls', async () => {
    hits = []
    vi.stubEnv('MOUNT_UPSTREAM_URL', '')
    reloadEnv()
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Cart', mountUrl: MOUNT })
      expect(r.isError).toBe(true)
      expect(r.raw).toContain('MOUNT_UPSTREAM_URL')
      expect(hits).toEqual([])
      expect(store.getCanvas('c1')!.frames).toHaveLength(0)
    } finally {
      await close()
    }
  })

  it('refuses a screen the mount does not list, naming its screens, and writes nothing', async () => {
    const { client, close } = await connect()
    try {
      const r = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'Drama',
        mountUrl: MOUNT,
        screen: 'shortdrama',
      })
      expect(r.isError).toBe(true)
      expect(r.raw).toContain('no screen "shortdrama"')
      expect(r.raw).toContain('did you mean "ShortDrama"')
      expect(r.raw).toContain('Cart, Cart Page, ShortDrama')
      expect(r.raw).toContain('Published mounts:')
      expect(r.raw).toContain('/api/mounts/apps/shop/main/')
      expect(store.getCanvas('c1')!.frames).toHaveLength(0)
    } finally {
      await close()
    }
  })

  it('accepts a listed screen, and any screen when the mount lists none', async () => {
    const { client, close } = await connect()
    try {
      const listed = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'Drama',
        mountUrl: MOUNT,
        screen: 'ShortDrama',
      })
      expect(listed.isError).toBe(false)
      const unlisted = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'Main',
        mountUrl: '/api/mounts/apps/shop/main/',
        screen: 'Anything',
      })
      expect(unlisted.isError).toBe(false)
      expect(store.getCanvas('c1')!.frames).toHaveLength(2)
    } finally {
      await close()
    }
  })
})

describe('switch_mount_branch (RC-619)', () => {
  const NEXT = '/api/mounts/apps/shop/next/'
  async function setup() {
    await configure(await startUpstream())
    answer = {
      status: 200,
      body: [
        { app: 'shop', branch: 'design-cart', screens: ['Cart'] },
        { app: 'shop', branch: 'next', screens: ['Cart', 'Home'] },
      ],
    }
    routes = {
      '/apps/shop/design-cart/meta.json': { status: 200, body: {} },
      '/apps/shop/next/meta.json': { status: 200, body: {} },
    }
    const session = await connect()
    const made = await call(session.client, 'upsert_mount_frame', {
      canvasId: 'c1',
      title: 'Cart',
      mountUrl: MOUNT,
      screen: 'Cart',
    })
    const id = (made.parsed.frame as { id: string }).id
    return { ...session, id }
  }
  const framesNow = () => store.getCanvas('c1')!.frames

  it('appends a page for another branch and reuses it on the next insert', async () => {
    const { client, close } = await setup()
    try {
      const before = { ...framesNow()[0]! }
      const args = { canvasId: 'c1', pageId: before.pageId, title: 'Cart', mountUrl: NEXT, screen: 'Cart' }
      const inserted = await call(client, 'upsert_mount_frame', args)
      expect(inserted.isError).toBe(false)
      const page = store.getCanvas('c1')!.pages!.at(-1)!
      expect(page.name).toBe('shop / next')
      expect(inserted.parsed.frame).toMatchObject({ pageId: page.id })
      expect(framesNow().find((frame) => frame.id === before.id)).toEqual(before)

      const again = await call(client, 'upsert_mount_frame', { ...args, title: 'Home', screen: 'Home' })
      expect(again.parsed.frame).toMatchObject({ pageId: page.id })
      expect(store.getCanvas('c1')!.pages).toHaveLength(3)
    } finally {
      await close()
    }
  })

  it('refuses an in-place switch on a page with a recorded source', async () => {
    const { client, close } = await setup()
    try {
      const args = { canvasId: 'c1', pageId: 'p1', title: 'Cart', mountUrl: NEXT, screen: 'Cart' }
      const added = await call(client, 'upsert_mount_frame', args)
      const { pageId } = added.parsed.frame as { pageId: string }
      const before = framesNow().map((frame) => ({ ...frame }))
      const switched = await call(client, 'switch_mount_branch', {
        canvas_id: 'c1',
        pageId,
        app: 'shop',
        branch: 'design-cart',
      })
      expect(switched.isError).toBe(true)
      expect(switched.raw).toContain('upsert_mount_frame')
      expect(framesNow()).toEqual(before)
    } finally {
      await close()
    }
  })

  it.each(['repoint', 'move'] as const)(
    'refuses a frameId %s that conflicts with the page source',
    async (operation) => {
      const { client, close, id } = await setup()
      try {
        const canvasId = 'c1'
        const added = await call(client, 'upsert_mount_frame', {
          canvasId,
          pageId: 'p1',
          title: 'Next cart',
          mountUrl: NEXT,
          screen: 'Cart',
        })
        expect(added.isError).toBe(false)
        const branchFrame = added.parsed.frame as { id: string; pageId: string }
        const target = operation === 'move' ? { frameId: id, pageId: branchFrame.pageId } : { frameId: branchFrame.id }
        const update = { canvasId, ...target, title: 'Updated home', x: 4000 }

        const before = structuredClone(store.getCanvas(canvasId))
        const refused = await call(client, 'upsert_mount_frame', { ...update, mountUrl: MOUNT, screen: 'Cart' })
        expect(refused.isError).toBe(true)
        expect(refused.raw).toContain('shop / next')
        expect(store.getCanvas(canvasId)).toEqual(before)

        const accepted = await call(client, 'upsert_mount_frame', { ...update, mountUrl: NEXT, screen: 'Home' })
        expect(accepted.isError).toBe(false)
        expect(accepted.parsed.frame).toMatchObject({ id: target.frameId, pageId: branchFrame.pageId })
        expect(detectMountUrl(store.getFrame(target.frameId)!.html)).toBe(`${NEXT}?screen=Home`)
      } finally {
        await close()
      }
    },
  )

  it.each(['repoint', 'move'] as const)('protects an inferred page source on frameId %s', async (operation) => {
    const { client, close, id } = await setup()
    try {
      const canvasId = 'c1'
      expect(store.getCanvas(canvasId)!.pages!.find((page) => page.id === 'p1')?.mount).toBeUndefined()
      let target = { frameId: id, pageId: undefined as string | undefined }
      if (operation === 'move') {
        const added = await call(client, 'upsert_mount_frame', { canvasId, title: 'Next home', mountUrl: NEXT })
        expect(added.isError).toBe(false)
        target = { frameId: (added.parsed.frame as { id: string }).id, pageId: 'p1' }
      }
      const update = { canvasId, ...target, title: 'Updated cart', x: 4000 }

      const before = structuredClone(store.getCanvas(canvasId))
      const refused = await call(client, 'upsert_mount_frame', { ...update, mountUrl: NEXT, screen: 'Home' })
      expect(refused.isError).toBe(true)
      expect(refused.raw).toContain('shop / design-cart')
      expect(store.getCanvas(canvasId)).toEqual(before)

      const accepted = await call(client, 'upsert_mount_frame', { ...update, mountUrl: MOUNT, screen: 'Cart' })
      expect(accepted.isError).toBe(false)
      expect(accepted.parsed.frame).toMatchObject({ id: target.frameId, pageId: 'p1', name: update.title })
    } finally {
      await close()
    }
  })

  it.each([{ id: 'archive' }, { id: 'ledger', ledger: true as const }, { id: 'finished' }])(
    'allows a mount to move into a mixed-use destination: $id',
    async (page) => {
      const { client, close, id } = await setup()
      try {
        const canvas = store.getCanvas('c1')!
        canvas.pages!.push({ ...page, name: page.id })
        const resident = await call(client, 'upsert_mount_frame', { canvasId: 'c1', title: 'Next', mountUrl: NEXT })
        actions.updateFrame(
          (resident.parsed.frame as { id: string }).id,
          { pageId: page.id },
          { kind: 'user', name: OWNER, color: '#000' },
        )
        const finished = page.id === 'finished'
        if (finished) canvas.pages!.find((candidate) => candidate.id === page.id)!.finished = { at: 1, by: OWNER }
        const result = await call(client, 'upsert_mount_frame', {
          canvasId: 'c1',
          pageId: page.id,
          frameId: id,
          title: 'Cart',
          mountUrl: MOUNT,
          x: 4000,
        })
        if (finished) expect(result.raw).toContain('Restore the page first')
        else expect(result.parsed).toMatchObject({ ok: true, frame: { id, pageId: page.id } })
      } finally {
        await close()
      }
    },
  )

  it('switches the same frame in place and reports the new screens without adding them', async () => {
    const { client, close, id } = await setup()
    try {
      const before = { ...framesNow()[0]! }
      const r = await call(client, 'switch_mount_branch', { canvas_id: 'c1', app: 'shop', branch: 'next' })
      expect(r.parsed).toMatchObject({ ok: true, switched: 1, missing: [], newScreens: ['Home'] })
      expect(framesNow()).toHaveLength(1)
      const after = framesNow()[0]!
      expect(after).toMatchObject({ id, x: before.x, y: before.y, width: before.width, height: before.height })
      expect(detectMountUrl(after.html)).toBe(`${NEXT}?screen=Cart`)
    } finally {
      await close()
    }
  })

  it('writes the missing-screen page and brings the screen back on the way back', async () => {
    const { client, close, id } = await setup()
    try {
      const listed = answer.body as { branch: string; screens: string[] }[]
      listed[1]!.screens = ['Home']
      const gone = await call(client, 'switch_mount_branch', { canvas_id: 'c1', app: 'shop', branch: 'next' })
      expect(gone.parsed).toMatchObject({ switched: 1, missing: [{ frameId: id, screen: 'Cart' }] })
      expect(framesNow()[0]!.html).toContain('Screen “Cart” is not in shop / next.')
      expect(detectMountUrl(framesNow()[0]!.html)).toBeNull()

      const back = await call(client, 'switch_mount_branch', { canvas_id: 'c1', app: 'shop', branch: 'design-cart' })
      expect(back.parsed).toMatchObject({ switched: 1, missing: [] })
      expect(framesNow()[0]!.id).toBe(id)
      expect(detectMountUrl(framesNow()[0]!.html)).toBe(`${MOUNT}?screen=Cart`)
    } finally {
      await close()
    }
  })

  it('will not merge two branches shown side by side unless told to', async () => {
    const { client, close } = await setup()
    try {
      const added = { canvasId: 'c1', title: 'Cart next', mountUrl: NEXT, screen: 'Cart', allowSecondBranch: true }
      const refused = await call(client, 'upsert_mount_frame', added)
      expect(refused.isError).toBe(true)
      expect(framesNow()).toHaveLength(1)
      const { mountMarkerHtml } = await import('../shared/mountApps.ts')
      const { systemContext } = await import('../server/writePolicy.ts')
      store.createFrame(
        systemContext(),
        'c1',
        { name: added.title, pageId: 'p1', html: mountMarkerHtml(`${NEXT}?screen=Cart`) },
        OWNER,
        { kind: 'new' },
      )
      const before = framesNow().map((f) => f.html)
      const args = { canvas_id: 'c1', app: 'shop', branch: 'next' }

      const r = await call(client, 'switch_mount_branch', args)
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(/design-cart \(1 frame\), next \(1 frame\).*mergeBranches/s)
      expect(framesNow().map((f) => f.html)).toEqual(before)

      const merged = await call(client, 'switch_mount_branch', { ...args, mergeBranches: true })
      expect(merged.parsed).toMatchObject({ ok: true, switched: 1 })
      expect(framesNow().map((f) => detectMountUrl(f.html))).toEqual([`${NEXT}?screen=Cart`, `${NEXT}?screen=Cart`])
    } finally {
      await close()
    }
  })

  it('changes no frame when one of them is locked', async () => {
    const { client, close, id } = await setup()
    try {
      const second = await call(client, 'upsert_mount_frame', {
        canvasId: 'c1',
        title: 'Cart again',
        mountUrl: MOUNT,
        screen: 'Cart',
      })
      const locked = (second.parsed.frame as { id: string }).id
      const lockedResult = await call(client, 'update_frame', { frame_id: locked, locked: true })
      expect(lockedResult.isError, lockedResult.raw).toBe(false)
      expect(store.getFrame(locked)?.locked).toBe(true)
      const before = framesNow().map((f) => f.html)

      const r = await call(client, 'switch_mount_branch', { canvas_id: 'c1', app: 'shop', branch: 'next' })
      expect(r.isError).toBe(true)
      expect(framesNow().map((f) => f.html)).toEqual(before)
      expect(store.getCanvas('c1')!.frames.find((f) => f.id === id)!.html).toContain('design-cart')
    } finally {
      await close()
    }
  })

  it('says a branch is not built and changes nothing', async () => {
    const { client, close } = await setup()
    try {
      const html = framesNow()[0]!.html
      const r = await call(client, 'switch_mount_branch', { canvas_id: 'c1', app: 'shop', branch: 'nope' })
      expect(r.isError).toBe(true)
      expect(r.raw).toMatch(/shop \/ nope is not built/)
      routes['/apps/shop/next/meta.json'] = { status: 404, body: {} }
      const unbuilt = await call(client, 'switch_mount_branch', { canvas_id: 'c1', app: 'shop', branch: 'next' })
      expect(unbuilt.isError).toBe(true)
      expect(framesNow()[0]!.html).toBe(html)
    } finally {
      await close()
    }
  })

  it('refuses a canvas this account cannot write', async () => {
    await configure(await startUpstream())
    const { client, close } = await connect()
    try {
      const r = await call(client, 'switch_mount_branch', { canvas_id: 'nope', app: 'shop', branch: 'next' })
      expect(r.isError).toBe(true)
      expect(hits).toEqual([])
    } finally {
      await close()
    }
  })
})

describe('compose_screen shared MCP route', () => {
  it('is available with resident parity and refuses inaccessible and non-Compose frames', async () => {
    const { client, close } = await connect()
    try {
      expect((await client.listTools()).tools.some((t) => t.name === 'compose_screen')).toBe(true)
      const r = await call(client, 'compose_screen', { canvas_id: 'c1', frame_id: 'missing' })
      expect(r.isError).toBe(true)
      expect(r.raw).toContain('Frame not found')
      const no = await call(client, 'compose_screen', { canvas_id: 'other', frame_id: 'missing' })
      expect(no.isError).toBe(true)
    } finally {
      await close()
    }
  })
})
