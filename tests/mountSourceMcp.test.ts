import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import express from 'express'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Canvas, Frame } from '../shared/types.ts'

/**
 * Where a mounted screen comes from (RC-636): `get_canvas`, `get_frame` and `list_mounted_apps` over MCP. The real
 * store runs; the mount host and GitHub are one local HTTP server, and persistence is mocked.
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
vi.mock('../server/assets.ts', async (original) => ({
  ...(await original<typeof import('../server/assets.ts')>()),
  imagesForFrames: async () => new Map(),
}))

const actions = await import('../server/actions.ts')
const github = await import('../server/github.ts')
const { buildMcpServer } = await import('../server/mcp.ts')
const { store } = await import('../server/store.ts')
const { reloadEnv } = await import('../server/env.ts')
const { mountFiles, mountProxy } = await import('../server/mountProxy.ts')
const { issueMountTicket } = await import('../server/mountTicket.ts')

const OWNER = 'owner-1'
const SHA = 'a'.repeat(40)
const URL_PART = 'github.com/acme/secret-app'

const frame = (id: string, canvasId: string, pageId: string, url: string): Frame =>
  ({
    id,
    canvasId,
    pageId,
    name: id,
    x: 0,
    y: 0,
    width: 400,
    height: 800,
    html: `<!doctype html><html><head><meta name="doop-mount" content="${url}"></head><body></body></html>`,
    createdAt: 0,
    updatedAt: 0,
    updatedBy: 'x',
  }) as Frame

const mount = (branch: string, screen: string) => `/api/mounts/apps/shop/${branch}/?screen=${screen}`

/* GitHub knows two branches: `design/cart` moved 3 commits past the build, `design/old` was deleted */
const answers: Record<string, unknown> = {
  '/repos/acme/secret-app': { default_branch: 'main' },
  [`/repos/acme/secret-app/commits/${SHA}`]: { sha: SHA },
  [`/repos/acme/secret-app/commits/${SHA}/pulls`]: [{ head: { ref: 'design/old' } }],
  '/repos/acme/secret-app/branches?per_page=100': ['main', 'design/cart', 'design/bare', 'design/fork'].map((name) => ({
    name,
  })),
  '/repos/acme/secret-app/branches/design%2Fcart': { name: 'design/cart' },
  [`/repos/acme/secret-app/compare/${SHA}...design%2Fcart`]: { ahead_by: 3, behind_by: 0 },
  '/repos/acme/secret-app/compare/main...design%2Fcart': { ahead_by: 4, behind_by: 2 },
  '/apps/index.json': {
    mounts: ['design-cart', 'design-old'].map((branch) => ({
      app: 'shop',
      branch,
      mountUrl: `/api/mounts/apps/shop/${branch}/`,
      screens: ['Cart'],
      meta: { sha: SHA },
    })),
  },
  '/apps/shop/design-cart/meta.json': {
    sha: SHA,
    builtAt: '2026-01-02T03:04:05.000Z',
    screens: ['Cart'],
  },
  '/apps/shop/design-cart/source.json': { branch: 'design/cart', sources: { Cart: 'app/src/Cart.kt:12' } },
  /* published under another name than the branch it was built from */
  '/apps/shop/preview/meta.json': { sha: SHA },
  '/apps/shop/preview/source.json': { branch: 'design/cart' },
  /* nothing recorded the branch: `design/bare` holds the build's commit, `design/fork` has its folder's name only */
  '/apps/shop/design-bare/meta.json': { sha: SHA },
  '/apps/shop/design-fork/meta.json': { sha: SHA },
  '/repos/acme/secret-app/branches/design%2Fbare': { name: 'design/bare' },
  [`/repos/acme/secret-app/compare/${SHA}...design%2Fbare`]: { ahead_by: 0, behind_by: 0 },
  [`/repos/acme/secret-app/compare/${SHA}...design%2Ffork`]: { ahead_by: 7, behind_by: 40 },
  '/apps/shop/design-old/meta.json': { sha: SHA, screens: ['Cart'] },
  '/apps/shop/design-old/source.json': { branch: 'design/old' },
}

let host: Server
beforeAll(async () => {
  host = createServer((req, res) => {
    /* like the real host, any spelling of a published source.json is served, whatever its query */
    const path = decodeURIComponent((req.url ?? '').split('?v=')[0]!)
    const file = path.replace(/source\.json(\.br|\.gz)?\/?$/i, 'source.json')
    const body = answers[req.url ?? ''] ?? answers[file]
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body ?? { message: 'Not Found' }))
  })
  await new Promise<void>((r) => host.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(host.address() as AddressInfo).port}`
  vi.stubEnv('MOUNT_UPSTREAM_URL', url)
  vi.stubEnv('GITHUB_API_URL', url)
  reloadEnv()
})
afterAll(async () => {
  vi.unstubAllEnvs()
  reloadEnv()
  await new Promise<void>((r) => host.close(() => r()))
})

beforeEach(() => {
  const canvas = (id: string, over: Partial<Canvas>): Canvas => ({
    id,
    name: id,
    ownerId: OWNER,
    createdAt: 0,
    updatedAt: 0,
    pages: [
      { id: `${id}-p1`, name: 'Page 1' },
      { id: `${id}-p2`, name: 'Empty' },
    ],
    frames: [
      frame(`${id}-cart`, id, `${id}-p1`, mount('design-cart', 'Cart')),
      frame(`${id}-old`, id, `${id}-p1`, mount('design-old', 'Cart')),
    ],
    ...over,
  })
  store.init([canvas('mine', {}), canvas('theirs', { ownerId: 'someone-else', linkAccess: 'view' })])
  actions.wire(
    () => {},
    () => {},
  )
  vi.spyOn(github, 'connectionsOn').mockImplementation(async (canvasIds) =>
    canvasIds.map((canvasId) => ({
      id: `g-${canvasId}`,
      canvasId,
      repo: 'acme/secret-app',
      branch: 'main',
      token: 't',
      installationId: null,
      deployUrl: null,
      createdBy: 'x',
      createdAt: 0,
      lastSyncedAt: null,
      buildBranch: null,
      buildSha: null,
    })),
  )
})

async function call(user: string, name: string, args: Record<string, unknown>) {
  const server = buildMcpServer('Test Owner', user)
  const client = new Client({ name: 'mount-source-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  const result = await client.callTool({ name, arguments: args })
  await client.close()
  await server.close()
  const raw = (result.content as { text: string }[])[0]!.text
  return { raw, data: JSON.parse(raw) }
}

const cart = {
  app: 'shop',
  mount: 'design-cart',
  repository: `https://${URL_PART}`,
  branch: 'design/cart',
  commit: SHA,
  builtAt: '2026-01-02T03:04:05.000Z',
  branchExists: true,
  commitsNotInBuild: 3,
  commitsBehindDefaultBranch: 2,
}

describe('mounted screen source (RC-636)', () => {
  it('get_canvas lists every branch a page shows, with whether it still exists', async () => {
    const { data } = await call(OWNER, 'get_canvas', { canvas_id: 'mine' })
    expect(data.pages[0].source).toEqual([
      cart,
      {
        ...cart,
        mount: 'design-old',
        branch: 'design/old',
        builtAt: 'unknown',
        branchExists: false,
        commitsNotInBuild: 'unknown',
        commitsBehindDefaultBranch: 'unknown',
      },
    ])
    expect(data.pages[1].source).toBeUndefined()
  })

  /* the contract: a mount frame never comes back without its source fields */
  it('get_frame adds screen, file and line, and says unknown when the build does not know', async () => {
    const known = await call(OWNER, 'get_frame', { frame_id: 'mine-cart' })
    expect(known.data.source).toEqual({ ...cart, screen: 'Cart', file: 'app/src/Cart.kt', line: 12 })
    const unknown = await call(OWNER, 'get_frame', { frame_id: 'mine-old' })
    expect(unknown.data.source).toMatchObject({ screen: 'Cart', file: 'unknown', line: 'unknown' })
  })

  it('takes the branch the build recorded, whatever the mount is called', async () => {
    store.getFrame('mine-cart')!.html = store.getFrame('mine-cart')!.html.replace('design-cart', 'preview')
    const { data } = await call(OWNER, 'get_frame', { frame_id: 'mine-cart' })
    expect(data.source).toMatchObject({ mount: 'preview', branch: 'design/cart', branchExists: true })
  })

  it('names an unrecorded branch only when it contains the commit of the build', async () => {
    const at = async (folder: string) => {
      const cartFrame = store.getFrame('mine-cart')!
      cartFrame.html = cartFrame.html.replace(/apps\/shop\/[\w-]+\//, `apps/shop/${folder}/`)
      return (await call(OWNER, 'get_frame', { frame_id: 'mine-cart' })).data.source
    }
    expect(await at('design-bare')).toMatchObject({ branch: 'design/bare', branchExists: true })
    expect(await at('design-fork')).toMatchObject({ branch: 'unknown', branchExists: 'unknown', commit: SHA })
  })

  it('refuses source.json to a signed-in client of the mount proxy and still serves meta.json', async () => {
    const app = express().use('/api/mounts', mountProxy)
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => server.once('listening', () => r()))
    const { port } = server.address() as AddressInfo
    /* fetch drops `#fragment` before sending, so the request line is written as given */
    const get = (name: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const path = `/api/mounts/apps/shop/design-cart/${name}`
        request({ host: '127.0.0.1', port, path }, (res) => {
          let body = ''
          res.on('data', (chunk) => (body += chunk))
          res.on('end', () => resolve({ status: res.statusCode!, body }))
        })
          .on('error', reject)
          .end()
      })
    const names = ['source.json', 'source.json.br', 'source.json.gz', '%73ource.json', 'SOURCE.JSON', 'source.json/']
    /* every way of saying more after the name: a query, a fragment (raw or encoded), and both */
    const endings = ['', '?v=1', '#', '#x', '#/meta.json', '?v=1#x', '%23x']
    const served: string[] = []
    for (const name of names)
      for (const ending of endings) {
        const res = await get(name + ending)
        if (res.status < 400 || res.body.includes('Cart.kt')) served.push(`${name}${ending} ${res.status}`)
      }
    expect(served).toEqual([])
    /* a path the upstream would be asked for in another form is refused, whatever it names */
    expect((await get('meta.json#x')).status).toBe(400)
    expect((await get('meta.json')).status).toBe(200)
    await new Promise<void>((r) => server.close(() => r()))
  })

  it('refuses source.json to an isolated page that holds a ticket for the mount (RC-549)', async () => {
    const app = express().use('/api/mount-files', mountFiles)
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>((r) => server.once('listening', () => r()))
    const { port } = server.address() as AddressInfo
    const origin = `http://127.0.0.1:${port}`
    const previousOrigin = process.env.MOUNT_PUBLIC_ORIGIN
    vi.stubEnv('MOUNT_PUBLIC_ORIGIN', origin)
    reloadEnv()
    try {
      const ticket = issueMountTicket('/apps/shop/design-cart/')
      const get = async (name: string) =>
        (await fetch(`${origin}/api/mount-files/${ticket}/apps/shop/design-cart/${name}`)).status
      expect(await get('meta.json')).toBe(200)
      for (const name of ['source.json', 'source.json.br', '%73ource.json', 'SOURCE.JSON?v=1'])
        expect(await get(name), name).toBe(404)
    } finally {
      vi.stubEnv('MOUNT_PUBLIC_ORIGIN', previousOrigin)
      reloadEnv()
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('list_mounted_apps gives the repository URL and real branch name', async () => {
    const { data } = await call(OWNER, 'list_mounted_apps', {})
    expect(data.apps.map((a: { repository: string; branchName: string }) => [a.repository, a.branchName])).toEqual([
      [`https://${URL_PART}`, 'design/cart'],
      [`https://${URL_PART}`, 'design/old'],
    ])
  })

  it('never tells a share-link visitor the repository', async () => {
    store.init([store.getCanvas('theirs')!])
    const results = [
      await call('visitor', 'get_canvas', { canvas_id: 'theirs' }),
      await call('visitor', 'get_frame', { frame_id: 'theirs-cart' }),
      await call('visitor', 'list_mounted_apps', {}),
    ]
    for (const { raw } of results)
      for (const secret of ['secret-app', 'design/cart', 'Cart.kt']) expect(raw).not.toContain(secret)
    expect(results[1]!.data.source).toMatchObject({ repository: 'unknown', file: 'unknown', commit: SHA })
  })
})
