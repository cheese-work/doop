import type { FigmaJobResult } from '../shared/figmaJobs.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildMcpServer } from '../server/mcp.ts'
import { store } from '../server/store.ts'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import express from 'express'
import sharp from 'sharp'
import * as publicUrl from '../server/publicUrl.ts'
import { getAsset } from '../server/assets.ts'
import { sql } from 'drizzle-orm'
import type { drizzle } from 'drizzle-orm/pglite'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '../server/db/index.ts'
import { advanceFigmaJobs, figmaExtension } from '../server/figmaImport.ts'
import { integrationsRouter } from '../server/integrations.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import type { Canvas } from '../shared/types.ts'

vi.mock('../server/db/index.ts', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { drizzle: connect } = await import('drizzle-orm/pglite')
  return { db: connect(new PGlite()) }
})

let canvas: Canvas
const link = 'https://www.figma.com/design/NeutralFixture/Demo'
const api = 'https://api.figma.com/v1/'
const owner = 'figma-owner'
const collaborator = 'figma-collaborator'
const sample = {
  document: {
    id: '0:0',
    name: 'Document',
    type: 'DOCUMENT',
    children: [
      {
        id: '1:1',
        name: 'Screens',
        type: 'CANVAS',
        children: [
          { id: '1:2', name: 'Example screen', type: 'FRAME' },
          { id: '1:3', name: 'Hidden screen', type: 'FRAME', visible: false },
        ],
      },
    ],
  },
}
const fetchHttp = globalThis.fetch
let base = ''

beforeAll(async () => {
  const { migrate } = await import('drizzle-orm/pglite/migrator')
  await migrate(db as unknown as ReturnType<typeof drizzle>, { migrationsFolder: 'server/db/migrations' })

  canvas = store.createCanvas('Figma import fixture', owner)
  const app = express()
  app.use(express.json(), (req, _res, next) => {
    const id = req.get('X-Test-User') ?? owner
    req.user = { id, name: id } as NonNullable<typeof req.user>
    next()
  })
  app.use('/api/integrations', integrationsRouter)
  app.use(
    '/api/canvases/:id/figma',
    figmaExtension.canvasRouter!({
      requireCanvas: (req, res, id, need) => {
        if (id === canvas.id && need === 'edit' && req.user?.id !== 'read-only') return canvas
        res.sendStatus(403)
        return null
      },
      takeImportSlot: () => true,
      undoRequest: () => {},
    }),
  )
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const bound = app.listen(0, '127.0.0.1', () => resolve(bound))
  })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return () => {
    server.close()
  }
}, 30_000)

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await db.execute(sql`DELETE FROM figma_jobs`)
  await db.execute(sql`DELETE FROM integrations WHERE provider = 'figma'`)
})

function request(path: string, user = owner, body?: unknown) {
  return fetchHttp(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Test-User': user },
    body: body ? JSON.stringify(body) : undefined,
  })
}
const list = (userId = owner) => request(`/api/canvases/${canvas.id}/figma`, userId, { url: link })

const route = () => `/api/canvases/${canvas.id}/figma`
const documentFixture = (frame: object, status = 200) =>
  Response.json(
    {
      document: { ...sample.document, children: [{ ...sample.document.children[0], children: [frame] }] },
    },
    { status, headers: { 'Retry-After': '64' } },
  )

async function readJob(id: string, userId = owner) {
  return (await (await request(`${route()}/jobs?id=${id}`, userId)).json()) as FigmaJobResult
}

async function drain(job: FigmaJobResult) {
  for (let step = 0; step < 100 && (await advanceFigmaJobs()); step++) {
    /* drain runnable work */
  }
  return readJob(job.id)
}

async function finish(response: Response) {
  expect(response.status).toBe(202)
  return drain(await response.json())
}

function provider(status = 200, tokenStatus = 200) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === api + 'me') return Response.json({ id: 'fixture-owner' }, { status: tokenStatus })
    if (url === api + 'files/NeutralFixture?geometry=paths')
      return documentFixture(
        {
          id: '1:2',
          name: 'Example screen',
          type: 'FRAME',
          layoutMode: 'VERTICAL',
          absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 480 },
          children: [
            {
              id: '1:4',
              name: 'Label',
              type: 'TEXT',
              characters: 'Editable & safe',
              style: { italic: true, textAlignHorizontal: 'CENTER' },
              opacity: 0.5,
              fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 0.5 }, opacity: 0.2 }],
              absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 24 },
            },
            {
              id: '1:5',
              name: 'Icon',
              type: 'VECTOR',
              fills: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
              fillGeometry: [{ path: 'M0 0H20V20Z' }],
              absoluteBoundingBox: { x: 0, y: 24, width: 20, height: 20 },
            },
          ],
        },
        status,
      )
    throw new Error('Unexpected provider request')
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function connect() {
  const token = randomBytes(24).toString('hex')
  const response = await request('/api/integrations/figma/token', owner, { token })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ figma: { connected: true, refused: false } })
  const result = await db.execute<{ access_token: string }>(
    sql`SELECT access_token FROM integrations WHERE provider = 'figma'`,
  )
  const stored = result.rows[0]?.access_token
  expect(stored?.startsWith('enc:v1:')).toBe(true)
  expect(stored === token).toBe(false)
}

describe('Figma connection and frame browser', () => {
  it('requires an owned connection and canvas edit rights before contacting Figma', async () => {
    const fetchMock = provider()
    expect((await list()).status).toBe(409)
    expect((await list('read-only')).status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
    await connect()
    expect((await list(collaborator)).status).toBe(409)
    expect(fetchMock.mock.calls).toEqual([[api + 'me', expect.objectContaining({ redirect: 'error' })]])
    const listed = await list()
    expect(await finish(listed)).toMatchObject({ total: 1, state: 'done' })
  })

  it('reports provider refusal when the stored token has no known expiry', async () => {
    provider()
    await connect()
    provider(403, 403)
    const denied = await list()
    expect(await finish(denied)).toMatchObject({ state: 'paused', recovery: 'reconnect' })
    const result = await request('/api/integrations')
    expect(await result.json()).toMatchObject({ figma: { connected: true, refused: true } })
  })

  it('rejects MCP import for a caller with view-only access', async () => {
    const fetchMock = provider()
    const sharedCanvas = store.createCanvas('View-only Figma fixture', collaborator)
    sharedCanvas.linkAccess = 'view'
    await connect()
    fetchMock.mockClear()
    const client = new Client({ name: 'figma-viewer-test', version: '1.0.0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await buildMcpServer('Figma viewer', owner).connect(b)
    await client.connect(a)
    try {
      const target = { canvas_id: sharedCanvas.id, agent_name: 'Fixture agent' }
      expect((await client.callTool({ name: 'get_canvas', arguments: target })).isError).toBeFalsy()
      const result = await client.callTool({ name: 'import_figma', arguments: { ...target, url: link } })
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([expect.objectContaining({ text: expect.stringContaining('accessible') })])
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      await client.close()
    }
  })

  it('imports editable HTML over MCP and skips a retry from the browser', async () => {
    provider()
    await connect()
    const client = new Client({ name: 'figma-test', version: '1.0.0' })
    const [a, b] = InMemoryTransport.createLinkedPair()
    await buildMcpServer('Figma owner', owner).connect(b)
    await client.connect(a)
    try {
      const result = await client.callTool({
        name: 'import_figma',
        arguments: { canvas_id: canvas.id, agent_name: 'Fixture agent', url: link, frame_ids: ['1:2'] },
      })
      expect(result.isError).toBeFalsy()
      const content = result.content as { text: string }[]
      const job = await drain(JSON.parse(content[0]!.text))
      expect(job).toMatchObject({ total: 1, state: 'done' })
      expect(await readJob(job.id, collaborator)).toBeNull()
      const rows = await store.load(canvas.id)
      const example = rows?.frames.find((frame) => frame.id === job.frames[0]?.frameId)
      expect(example?.html).toContain('display:flex')
      expect(example?.html).toContain('Editable &amp; safe')
      expect(example?.html).toContain('color:rgb(0 0 0 / 0.1)')
      expect(example?.html).toContain('opacity:0.5')
      expect(example?.html).toContain('font-style:italic;text-align:center')
      expect(example?.html).toContain('<svg')
      expect(example?.html).toContain('d="M0 0H20V20Z" fill="rgb(0 0 0 / 1)"')
      const retried = await request(`/api/canvases/${canvas.id}/figma`, owner, { url: link + '?node-id=1-2' })
      const receipt = await finish(retried)
      expect(receipt.frames[0]).toMatchObject({ state: 'existing', frameId: example?.id })
      const duplicate = await finish(await request(route(), owner, { url: link + '?node-id=1-2' }))
      expect(duplicate.frames[0]).toMatchObject({ state: 'existing', frameId: receipt.frames[0]?.frameId })
    } finally {
      await client.close()
    }
  })

  it('copies unsupported layers as named local images and refuses external asset hosts', async () => {
    provider()
    await connect()
    const imageUrl = 'https://s3-alpha-sig.figma.com/demo.png'
    let upstreamAsset = 'https://example.test/untrusted.png'
    const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    const assetFetch = vi
      .spyOn(publicUrl, 'fetchPinnedPublicUrl')
      .mockImplementation(async () => new Response(new Uint8Array(pixel), { headers: { 'Content-Type': 'image/png' } }))
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === api + 'files/NeutralFixture?geometry=paths') {
          return documentFixture({
            id: '1:6',
            name: 'Composite',
            type: 'FRAME',
            layoutMode: 'VERTICAL',
            counterAxisAlignItems: 'CENTER',
            absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 480 },
            children: [
              {
                id: '1:7',
                name: 'Photo layer',
                type: 'RECTANGLE',
                fills: [{ type: 'IMAGE' }],
                absoluteBoundingBox: { x: 10, y: 10, width: 32, height: 32 },
              },
              {
                id: '1:8',
                name: 'Styled button',
                type: 'FRAME',
                opacity: 0.5,
                rectangleCornerRadii: [8, 8, 0, 0],
                fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 0.1 }],
                strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
                effects: [{ type: 'DROP_SHADOW', visible: true }],
                absoluteBoundingBox: { x: 100, y: 50, width: 120, height: 48 },
                children: [
                  {
                    id: '1:9',
                    name: 'Button label',
                    type: 'TEXT',
                    characters: 'Continue',
                    style: { italic: true, textAlignHorizontal: 'CENTER' },
                  },
                ],
              },
              {
                id: '1:10',
                name: 'Divider',
                type: 'LINE',
                absoluteBoundingBox: { x: 100, y: 100, width: 120, height: 0 },
                absoluteRenderBounds: { x: 100, y: 99, width: 120, height: 2 },
                strokes: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0 } }],
                strokeGeometry: [{ path: 'M0 -1H120V1H0Z' }],
              },
            ],
          })
        }
        if (url.startsWith(api + 'images/NeutralFixture?')) {
          const ids = new URL(url).searchParams.get('ids')?.split(',') ?? []
          return Response.json({ images: Object.fromEntries(ids.map((id) => [id, upstreamAsset])) })
        }
        throw new Error('Unexpected provider request')
      }),
    )
    const body = { url: link + '?node-id=1-6' }
    const route = `/api/canvases/${canvas.id}/figma`
    const failed = await finish(await request(route, owner, body))
    expect(failed.frames[0]).toMatchObject({ state: 'failed' })
    expect(assetFetch).not.toHaveBeenCalled()
    upstreamAsset = imageUrl
    const resumed = await (await request(`${route}/jobs?id=${failed.id}`, owner, {})).json()
    const result = await drain(resumed)
    expect(result.frames[0]?.fallbacks).toEqual(['Photo layer', 'Styled button', 'Divider'])
    const html = store.getFrame(result.frames[0]?.frameId ?? '')?.html
    expect(html).toContain('align-items:center')
    expect(html).toMatch(/alt="Divider" style="[^"]*top:-1px;width:120px;height:2px/)
    const assetId = html?.match(/src="\/a\/([\w-]+)\.png"/)?.[1]
    expect(assetId).toBeTruthy()
    expect((await getAsset(assetId ?? ''))?.buf.equals(pixel)).toBe(true)
    const [downloadUrl, options] = assetFetch.mock.calls[0] ?? []
    expect(String(downloadUrl)).toBe(imageUrl)
    expect(options?.redirect).toBe('manual')
    expect(options?.headers).not.toHaveProperty('X-Figma-Token')
  })

  it('renders each Figma style or reports its layer as a local PNG fallback', async () => {
    provider()
    await connect()
    const cases = [
      { name: 'Line height', properties: { style: { lineHeightPx: 28 } }, css: 'line-height:28px' },
      { name: 'Letter spacing', properties: { style: { letterSpacing: -0.5 } }, css: 'letter-spacing:-0.5px' },
      { name: 'Underline', properties: { style: { textDecoration: 'UNDERLINE' } } },
      { name: 'Strikethrough', properties: { style: { textDecoration: 'STRIKETHROUGH' } } },
      { name: 'Text case', properties: { style: { textCase: 'UPPER' } } },
      { name: 'Vertical alignment', properties: { style: { textAlignVertical: 'BOTTOM' } } },
      { name: 'Ordered list', properties: { lineTypes: ['ORDERED'] } },
      { name: 'Bullet list', properties: { lineTypes: ['UNORDERED'] } },
      { name: 'Paragraph spacing', properties: { style: { paragraphSpacing: 12 } } },
      { name: 'Paragraph indent', properties: { style: { paragraphIndent: 8 } } },
      { name: 'Line limit', properties: { style: { textTruncation: 'ENDING', maxLines: 2 } } },
      {
        name: 'Mixed styles',
        properties: { characterStyleOverrides: [0, 1], styleOverrideTable: { 1: { fontWeight: 700 } } },
      },
      {
        name: 'Rotation',
        properties: {
          relativeTransform: [
            [0, -1, 0],
            [1, 0, 0],
          ],
        },
      },
      { name: 'Wrap layout', properties: { type: 'FRAME', layoutMode: 'HORIZONTAL', layoutWrap: 'WRAP' } },
      { name: 'Layer blend mode', properties: { blendMode: 'MULTIPLY' } },
      {
        name: 'Paint blend mode',
        properties: { fills: [{ type: 'SOLID', blendMode: 'SCREEN', color: { r: 1, g: 1, b: 1 } }] },
      },
      {
        name: 'Default styles',
        properties: {
          lineTypes: ['NONE'],
          style: { textCase: 'ORIGINAL', textDecoration: 'NONE', textAlignVertical: 'TOP' },
          characterStyleOverrides: [0, 0],
          relativeTransform: [
            [1, 0, 12],
            [0, 1, 16],
          ],
          blendMode: 'PASS_THROUGH',
        },
        css: 'white-space:pre-wrap',
      },
    ].map((entry, index) => ({ ...entry, id: `2:${index + 2}` }))
    const frame = {
      id: '2:1',
      name: 'Style coverage',
      type: 'FRAME',
      absoluteBoundingBox: { x: 0, y: 0, width: 320, height: 480 },
      children: cases.map(({ name, properties, id }, index) => ({
        id,
        name,
        type: 'TEXT',
        characters: 'Editable sample',
        absoluteBoundingBox: { x: 0, y: index * 32, width: 120, height: 32 },
        ...properties,
      })),
    }
    const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    vi.spyOn(publicUrl, 'fetchPinnedPublicUrl').mockImplementation(async () => new Response(new Uint8Array(pixel)))
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === api + 'files/NeutralFixture?geometry=paths') return documentFixture(frame)
      if (url.startsWith(api + 'images/NeutralFixture?')) {
        const ids = new URL(url).searchParams.get('ids')?.split(',') ?? []
        return Response.json({
          images: Object.fromEntries(ids.map((id) => [id, 'https://s3-alpha-sig.figma.com/demo.png'])),
        })
      }
      throw new Error('Unexpected provider request')
    })
    const response = await request(`/api/canvases/${canvas.id}/figma`, owner, { url: link + '?node-id=2-1' })
    const result = (await finish(response)).frames[0]!
    const html = store.getFrame(result.frameId ?? '')?.html ?? ''
    for (const { name, css } of cases) {
      if (css) {
        expect.soft(result.fallbacks, name).not.toContain(name)
        expect
          .soft(html, name)
          .toMatch(new RegExp(`${DOOP_ATTR.name}="${name}" style="[^"]*${css}[^"]*">Editable sample</div>`))
      } else {
        expect.soft(result.fallbacks, name).toContain(name)
        expect.soft(html, name).toMatch(new RegExp(`<img src="/a/[^"]+[.]png" alt="${name}"`))
      }
    }
  })

  it('reports a known stored expiry and a replacement clears it', async () => {
    provider()
    await connect()
    await db.execute(sql`UPDATE integrations SET expires_at = 1 WHERE provider = 'figma'`)
    const status = await request('/api/integrations')
    expect(await status.json()).toMatchObject({ figma: { connected: true, expired: true, refused: false } })
    expect(await (await list()).json()).toMatchObject({ recovery: 'reconnect' })
    await connect()
    expect(await (await request('/api/integrations')).json()).toMatchObject({ figma: { expired: false } })
  })

  it('reports file access denial without invalidating a working token', async () => {
    provider(403)
    await connect()
    const result = await list()
    expect(await finish(result)).toMatchObject({ state: 'paused', recovery: 'access_denied' })
    expect(await (await request('/api/integrations')).json()).toMatchObject({ figma: { refused: false } })
  })

  it('accounts for all frames and reads a file once, including when it exceeds 25 frames', async () => {
    provider()
    await connect()
    const page = { id: '7:1', name: 'Large page', type: 'CANVAS' }
    const frames = Array.from({ length: 27 }, (_, index) => ({
      id: `7:${index + 2}`,
      name: `Frame ${index + 1}`,
      type: 'FRAME',
      absoluteBoundingBox: { x: index * 200, y: 0, width: 100, height: 100 },
    }))
    const fetchMock = vi.fn(async () =>
      Response.json({
        document: { ...sample.document, children: [{ ...page, children: frames }] },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const result = await finish(await list())
    expect(result).toMatchObject({ state: 'done', total: 27 })
    expect(result.frames.map(({ state }) => state)).toEqual(Array(27).fill('imported'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('persists Retry-After and resumes an expired lease without a duplicate frame', async () => {
    provider(429)
    await connect()
    const enqueue = await list()
    const job = await finish(enqueue)
    expect(job).toMatchObject({ state: 'waiting' })
    expect(job.retryAt).toBeGreaterThan(Date.now() + 60_000)
    expect(await advanceFigmaJobs()).toBe(false)
    provider(503)
    await db.execute(sql`UPDATE figma_jobs SET retry_at = 0 WHERE id = ${job.id}`)
    expect(await advanceFigmaJobs()).toBe(true)
    expect(await readJob(job.id)).toMatchObject({ state: 'waiting', error: 'Figma is temporarily unavailable.' })
    provider()
    await db.execute(sql`UPDATE figma_jobs SET retry_at = 0 WHERE id = ${job.id}`)
    expect(await advanceFigmaJobs()).toBe(true)
    expect(await advanceFigmaJobs()).toBe(true)
    const first = await readJob(job.id)
    expect(first.frames[0]?.frameId).toBeTruthy()
    await db.execute(
      sql`UPDATE figma_jobs SET state = 'running', lease = 'expired', lease_until = 0, frames = '[]' WHERE id = ${job.id}`,
    )
    const recovered = await drain(job)
    expect(recovered).toMatchObject({
      state: 'done',
      total: 1,
      frames: [{ state: 'existing', frameId: first.frames[0]?.frameId }],
    })
  })
})
