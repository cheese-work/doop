import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { setTimeout as delay } from 'node:timers/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import WebSocket from 'ws'
import { Client, startServer, type Server } from './harness.ts'

let server: Server
beforeAll(async () => {
  server = await startServer()
}, 70_000)
afterAll(() => server?.stop())

async function ok(response: Promise<Response>) {
  const res = await response
  const text = await res.text()
  expect(res.status, text).toBe(200)
  return JSON.parse(text)
}

async function restart() {
  await server.stop({ keepData: true })
  server = await startServer({}, server.dataDir)
}

it('closes every live surface and restores the same canvas data and library links after restart', async () => {
  const owner = await new Client(server).signUp('canvas-trash@example.test', 'Canvas owner')
  const visitor = await new Client(server).signUp('canvas-visitor@example.test', 'Visitor')
  const { id: workspaceId } = await ok(owner.post('/api/workspaces', { name: 'Trash workspace' }))
  const { id, pages } = await ok(owner.post('/api/canvases', { name: 'A board', workspaceId }))
  const path = `/api/canvases/${id}`
  await ok(owner.patch(path, { linkAccess: 'edit' }))
  const { id: frameId } = await ok(owner.post(`${path}/frames`, { name: 'Keep this frame', html: '<p>Original</p>' }))
  const frame = `/api/frames/${frameId}`
  await ok(owner.patch(frame, { html: '<p>Canvas Trash</p>' }))
  const { id: comment } = await ok(
    owner.post(`${path}/comments`, { pageId: pages[0].id, x: 0, y: 0, text: 'Keep this comment' }),
  )
  await ok(owner.post(`${path}/tokens`, { tokens: [{ name: '--brand', type: 'color', value: '#0177d3' }] }))
  await ok(owner.put(`${path}/guidelines/brand`, { markdown: 'Use brand blue.', title: 'Brand' }))
  const { component } = await ok(
    owner.post(`${path}/components`, { name: 'Button', html: '<button>Library button</button>' }),
  )
  await ok(owner.post(`${path}/library/publish`, {}))
  await ok(owner.put(`${path}/publish`, { category: 'other' }))

  const { id: consumerId } = await ok(owner.post('/api/canvases', { name: 'Library consumer', workspaceId }))
  const consumer = `/api/canvases/${consumerId}`
  await ok(
    owner.post(`${consumer}/frames`, { name: 'Button instance', html: '<doop-use component="Button"></doop-use>' }),
  )
  const componentLink = { id: component.id, source: expect.objectContaining({ canvasId: id, library: true }) }
  expect((await ok(owner.get(consumer))).components).toContainEqual(expect.objectContaining(componentLink))

  await server.settleWrites()
  const canvas = await ok(owner.get(path))
  const history = await ok(owner.get(`${frame}/versions`))
  expect(history).toHaveLength(1)
  const { secret } = await ok(owner.post('/api/agent-keys', { name: 'Trash test agent' }))
  const mcp = new McpClient({ name: 'trash-test', version: '1' })
  const call = (name: string, args = {}) => mcp.callTool({ name, arguments: args })
  const room = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: visitor.header() } })
  const events: string[] = []
  try {
    const joined = new Promise<void>((resolve, reject) => {
      room.on('open', () =>
        room.send(
          JSON.stringify({ type: 'join', canvasId: id, clientId: 'trash-test', name: 'Visitor', kind: 'user' }),
        ),
      )
      room.on('error', reject)
      room.on('message', (raw) => {
        const { type } = JSON.parse(String(raw))
        events.push(type)
        if (type === 'init') resolve()
      })
      room.once('close', () => reject(new Error('room closed before join')))
    })
    await Promise.race([
      joined,
      delay(5000).then(() => {
        throw new Error('room did not join')
      }),
    ])
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', server.base), {
        requestInit: { headers: { Authorization: `Bearer ${secret}` } },
      }),
    )
    expect((await call('get_canvas', { canvas_id: id })).isError).toBeFalsy()
    expect((await owner.delete(`${path}/forever`)).status).toBe(404)
    expect((await visitor.delete(path)).status).toBe(403)
    const closed = new Promise<number>((resolve) => room.once('close', resolve))
    await ok(owner.delete(path))
    expect(await Promise.race([closed, delay(5000, 'room did not close')])).toBe(4403)
    expect(events).toContain('canvas:deleted')
    expect(await visitor.joinWs(id)).toEqual({ kind: 'closed', code: 4404 })

    const expectHidden = async (url: string) => {
      expect(await ok(owner.get(url))).not.toContainEqual(expect.objectContaining({ id }))
    }
    await expectHidden('/api/canvases')
    await expectHidden(`/api/workspaces/${workspaceId}/libraries`)
    await expectHidden('/api/community')
    await expectHidden(`${consumer}/component-libraries`)
    for (const response of await Promise.all([
      visitor.get(path),
      owner.patch(path, { name: 'No change' }),
      owner.get(`${frame}/versions`),
      owner.get(`/i/${frameId}.png`),
      owner.post(`/api/comments/${comment}/replies`, { text: 'No change' }),
      owner.post(`/api/community/${id}/copy`),
      owner.post(`${path}/library/publish`, {}),
    ]))
      expect(response.status).toBe(404)

    expect((await call('get_canvas', { canvas_id: id })).isError).toBe(true)
    expect((await call('update_canvas', { canvas_id: id, name: 'No change', agent_name: 'Agent' })).isError).toBe(true)
    for (const [suffix, method] of [
      ['restore', 'POST'],
      ['forever', 'DELETE'],
    ]) {
      const resp = await fetch(`${server.base}${path}/${suffix}`, {
        method,
        headers: { Authorization: `Bearer ${secret}` },
      })
      expect(resp.status).toBe(401)
    }
    expect(await ok(visitor.get('/api/canvas-trash'))).toEqual([])
    expect((await visitor.post(`${path}/restore`)).status).toBe(403)
    expect((await visitor.delete(`${path}/forever`)).status).toBe(403)
  } finally {
    room.close()
    await mcp.close()
  }
  await restart()
  expect(await ok(owner.get('/api/canvas-trash'))).toContainEqual(
    expect.objectContaining({ id, name: 'A board', deletedBy: 'Canvas owner', deletedAt: expect.any(Number) }),
  )
  await ok(owner.post(`${path}/restore`))
  expect(await ok(visitor.get(path))).toMatchObject({
    id,
    frames: canvas.frames,
    tokens: canvas.tokens,
    guidelines: canvas.guidelines,
    components: canvas.components,
    publishedAt: canvas.publishedAt,
  })
  expect(await ok(owner.post(`/api/comments/${comment}/replies`, { text: 'Restored comment' }))).toMatchObject({
    text: 'Restored comment',
  })
  expect(await ok(owner.get(`${frame}/versions`))).toEqual(history)
  expect(await ok(owner.get(`${consumer}/component-libraries`))).toContainEqual(expect.objectContaining({ id }))
  expect((await ok(owner.get(consumer))).components).toContainEqual(expect.objectContaining(componentLink))
}, 60_000)

it('clears public sharing from a trashed canvas before it is restored', async () => {
  const owner = await new Client(server).signUp('canvas-trash-sharing@example.test', 'Sharing owner')
  const { id: workspaceId } = await ok(owner.post('/api/workspaces', { name: 'Trash sharing' }))
  const workspace = `/api/workspaces/${workspaceId}`
  const { id } = await ok(owner.post('/api/canvases', { name: 'Shared board', workspaceId }))
  const canvas = `/api/canvases/${id}`
  await ok(owner.post(`${canvas}/frames`, { name: 'Board frame' }))
  await ok(owner.patch(canvas, { linkAccess: 'view' }))
  await ok(owner.put(`${canvas}/publish`, { category: 'website' }))
  expect(await ok(owner.get(canvas))).toMatchObject({ linkAccess: 'view', publishedAt: expect.any(Number) })

  await ok(owner.delete(canvas))
  await ok(owner.patch(workspace, { linkSharing: 'off' }))
  await ok(owner.patch(workspace, { linkSharing: 'allowed' }))
  await ok(owner.post(`${canvas}/restore`))

  const restored = await ok(owner.get(canvas))
  expect(restored.linkAccess ?? 'none').toBe('none')
  expect(restored.publishedAt).toBeUndefined()
  expect((await owner.post(`/api/community/${id}/copy`)).status).toBe(404)
})

it('only Delete forever and account erasure remove canvas and frame rows', async () => {
  const owner = await new Client(server).signUp('canvas-erasure@example.test', 'Erasure test')
  const { id: forever } = await ok(owner.post('/api/canvases', { name: 'Delete forever' }))
  const { id: erased } = await ok(owner.post('/api/canvases', { name: 'Account erasure' }))
  const { id: kept } = await ok(owner.post('/api/canvases', { name: 'Unrelated control' }))
  const another = await new Client(server).signUp('canvas-control@example.test', 'Control')
  const unrelated = await ok(another.post('/api/canvases', { name: 'Other account canvas' }))
  for (const id of [forever, erased, kept, unrelated.id]) {
    await ok((id === unrelated.id ? another : owner).post(`/api/canvases/${id}/frames`, { name: 'A frame' }))
  }

  const counts = async (ids: string[]) => {
    await server.stop({ keepData: true })
    const db = new PGlite(`${server.dataDir}/data/pg`)
    try {
      return await Promise.all(
        ids.map(async (id) => {
          const result = await db.query<{ canvases: number; frames: number }>(
            'SELECT (SELECT count(*)::int FROM canvases WHERE id = $1) AS canvases, (SELECT count(*)::int FROM frames WHERE canvas_id = $1) AS frames',
            [id],
          )
          return result.rows[0]
        }),
      )
    } finally {
      await db.close()
      server = await startServer({}, server.dataDir)
    }
  }
  await ok(owner.delete(`/api/canvases/${forever}`))
  await ok(owner.delete(`/api/canvases/${erased}`))
  const present = { canvases: 1, frames: 1 }
  const gone = { canvases: 0, frames: 0 }
  expect(await counts([forever, erased, kept, unrelated.id])).toEqual([present, present, present, present])
  await ok(owner.delete(`/api/canvases/${forever}/forever`))
  expect(await counts([forever, erased, kept, unrelated.id])).toEqual([gone, present, present, present])
  await ok(owner.post('/api/auth/delete-user', { password: 'password12345' }))
  expect(await counts([forever, erased, kept, unrelated.id])).toEqual([gone, gone, gone, present])
}, 70_000)
