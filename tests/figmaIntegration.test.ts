import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { sql } from 'drizzle-orm'
import type { drizzle } from 'drizzle-orm/pglite'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { db } from '../server/db/index.ts'
import { figmaExtension } from '../server/figmaImport.ts'
import { integrationsRouter } from '../server/integrations.ts'
import type { Canvas } from '../shared/types.ts'

vi.mock('../server/db/index.ts', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { drizzle: connect } = await import('drizzle-orm/pglite')
  return { db: connect(new PGlite()) }
})

const canvas = { id: 'figma-test-canvas' } as Canvas
const link = 'https://www.figma.com/design/NeutralFixture/Demo'
const api = 'https://api.figma.com/v1/'
const owner = 'figma-owner'
const collaborator = 'figma-collaborator'
const outsider = 'figma-outsider'
const takeImportSlot = vi.fn((userId: string) => userId !== outsider)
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
      requireCanvas: async (req, res, id, need) => {
        await Promise.resolve()
        if (id === canvas.id && need === 'edit' && (req.user?.id === owner || req.user?.id === collaborator)) {
          return canvas
        }
        // If the handler replies before access resolves, keep that response for the test assertion.
        if (!res.headersSent) res.sendStatus(403)
        return null
      },
      takeImportSlot,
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
  vi.unstubAllGlobals()
  takeImportSlot.mockClear()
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

function provider(status = 200, tokenStatus = 200) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === api + 'me') return Response.json({ id: 'fixture-owner' }, { status: tokenStatus })
    if (url === api + 'files/NeutralFixture') return Response.json(sample, { status, headers: { 'Retry-After': '64' } })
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
  it('denies an outsider access to the owner’s Figma route before taking an import slot', async () => {
    const fetchMock = provider()
    expect((await list(outsider)).status).toBe(403)
    expect(takeImportSlot).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requires an owned connection and canvas edit rights before contacting Figma', async () => {
    const fetchMock = provider()
    expect((await list()).status).toBe(409)
    expect((await list('read-only')).status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
    await connect()
    expect((await list(collaborator)).status).toBe(409)
    expect(fetchMock.mock.calls).toEqual([[api + 'me', expect.objectContaining({ redirect: 'error' })]])
    const listed = await list()
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({ frames: [{ id: '1:2', name: 'Example screen' }] })
  })

  it('reports provider refusal when the stored token has no known expiry', async () => {
    provider()
    await connect()
    provider(403, 403)
    const denied = await list()
    expect(denied.status).toBe(403)
    expect(await denied.json()).toMatchObject({ recovery: 'reconnect' })
    const result = await request('/api/integrations')
    expect(await result.json()).toMatchObject({ figma: { connected: true, refused: true } })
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
    expect(result.status).toBe(403)
    expect(await result.json()).toMatchObject({ recovery: 'access_denied' })
    expect(await (await request('/api/integrations')).json()).toMatchObject({ figma: { refused: false } })
  })

  it('preserves Retry-After on rate limiting', async () => {
    provider(429)
    await connect()
    const response = await list()
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('64')
    expect(await response.json()).toEqual({ error: 'Figma rate limit. Retry in 64 seconds.' })
  })
})
