import { createServer, type ServerResponse } from 'node:http'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, expect, it } from 'vitest'
import sharp from 'sharp'
import { Client, startServer, type Server } from './harness.ts'
import { mountMarkerHtml } from '../shared/mountApps.ts'

let server: Server
let buildId = 'one'
let requests = 0
let delay = false
const sha = 'a'.repeat(40)
const publishPng = await sharp({ create: { width: 12, height: 8, channels: 3, background: 'blue' } })
  .png()
  .toBuffer()
let serveSnapshot: ((response: ServerResponse) => void) | undefined
let snapshotReads = 0
const upstream = createServer((req, res) => {
  if (req.url === '/apps/sample/main/snapshots/Home.png') {
    snapshotReads++
    if (serveSnapshot) return serveSnapshot(res)
    return void res.writeHead(404).end()
  }
  requests++
  if (delay) return void setTimeout(() => res.end(JSON.stringify({ buildId, sha })), 1500)
  res.end(JSON.stringify({ buildId, sha }))
})
beforeAll(async () => {
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  if (!address || typeof address === 'string') throw new Error('no upstream')
  server = await startServer({
    ADMIN_EMAILS: 'picture-admin@test.dev',
    MOUNT_UPSTREAM_URL: `http://127.0.0.1:${address.port}`,
  })
}, 70_000)
afterAll(async () => {
  await server?.stop()
  await new Promise<void>((resolve, reject) => upstream.close((e) => (e ? reject(e) : resolve())))
})

it('serves the validated publish PNG until an editor capture exists, with the same frame access and capture limits', async () => {
  const owner = await new Client(server).signUp('picture-owner@test.dev', 'Owner')
  const viewer = await new Client(server).signUp('picture-viewer@test.dev', 'Viewer')
  const canvas = await (await owner.post('/api/canvases', { name: 'Pictures' })).json()
  const frame = await (
    await owner.post(`/api/canvases/${canvas.id}/frames`, {
      name: 'Home',
      html: mountMarkerHtml('/api/mounts/apps/sample/main/?screen=Home'),
    })
  ).json()
  const path = `/api/frames/${frame.id}/mount-picture`
  const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: 'red' } })
    .png()
    .toBuffer()
  const body = { buildId, png: png.toString('base64') }
  const admin = await new Client(server).signUp('picture-admin@test.dev', 'Admin')
  const me = await (await owner.get('/api/me')).json()
  expect((await admin.post('/api/auth/admin/impersonate-user', { userId: me.id })).status).toBe(200)
  expect((await admin.post(path, body)).status).toBe(403)
  expect((await fetch(server.base + path, { method: 'POST' })).status).toBe(401)
  expect((await viewer.get(path)).status).toBe(403)
  const before = requests
  expect((await owner.get(path)).status).toBe(404)
  expect(requests).toBe(before)
  const missing = await owner.get(`/api/frames/${frame.id}/screenshot.png`)
  expect(await missing.text()).toContain('signed-in editor')
  const { secret } = await (await owner.post('/api/agent-keys', { name: 'Picture test' })).json()
  const agent = new McpClient({ name: 'picture-test', version: '1.0.0' })
  await agent.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', server.base), {
      requestInit: { headers: { Authorization: `Bearer ${secret}` } },
    }),
  )
  const screenshot = () => agent.callTool({ name: 'get_frame_screenshot', arguments: { frame_id: frame.id } })
  try {
    const expectPublishFailure = async (failure: string) => {
      const result = await screenshot()
      expect(result.isError).toBe(true)
      expect(result.content).toContainEqual({
        type: 'text',
        text: expect.stringContaining(`Publish picture unavailable (${failure}).`),
      })
      return result
    }
    const noPicture = await expectPublishFailure('HTTP status 404')
    expect(noPicture.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining('signed-in editor'),
    })
    serveSnapshot = (response) => {
      response.writeHead(302, { Location: 'https://example.invalid/private?token=fixture-secret' }).end()
    }
    const redirected = await expectPublishFailure('HTTP status 302')
    expect(JSON.stringify(redirected.content)).not.toMatch(/example\.invalid|fixture-secret/)
    serveSnapshot = (response) => {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(publishPng)
    }
    await expectPublishFailure('content type')
    serveSnapshot = (response) => {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': publishPng.length })
      response.write(publishPng.subarray(0, 8))
      setTimeout(() => response.end(publishPng.subarray(8)), 3_200)
    }
    const published = await screenshot()
    expect(published.isError ?? false).toBe(false)
    expect(published.content).toContainEqual({
      type: 'image',
      mimeType: 'image/png',
      data: publishPng.toString('base64'),
    })
    expect(published.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining(`Publish picture: build ${buildId}, commit ${sha}.`),
    })
    serveSnapshot = (response) => {
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(publishPng.subarray(0, 12))
    }
    await expectPublishFailure('PNG validation')
    serveSnapshot = (response) => {
      response.writeHead(200, { 'Content-Type': 'image/png' }).write(Buffer.alloc(2 * 1024 * 1024))
      response.end(Buffer.from([0]))
    }
    await expectPublishFailure('size limit')
    serveSnapshot = (response) => {
      buildId = 'switched'
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(publishPng)
    }
    await expectPublishFailure('build changed')
    buildId = body.buildId
    expect((await owner.get(path)).status).toBe(404)
    expect((await owner.post(path, body)).status).toBe(200)
    const reads = snapshotReads
    const captured = await screenshot()
    expect(captured.content).toContainEqual({
      type: 'image',
      mimeType: 'image/png',
      data: png.toString('base64'),
    })
    expect(captured.content).toContainEqual({
      type: 'text',
      text: expect.stringContaining(`Browser capture: build ${buildId}, commit ${sha}, captured`),
    })
    expect(snapshotReads).toBe(reads)
  } finally {
    await agent.close()
    serveSnapshot = undefined
  }
  expect(Buffer.from(await (await owner.get(path)).arrayBuffer())).toEqual(png)
  await owner.patch(`/api/canvases/${canvas.id}`, { linkAccess: 'view' })
  expect((await viewer.get(path)).status).toBe(200)
  expect((await viewer.post(path, body)).status).toBe(403)
  expect((await owner.post(path, { ...body, png: 'invalid' })).status).toBe(400)
  expect((await owner.post(path, { ...body, png: 'a'.repeat(2_800_001) })).status).toBe(400)
  buildId = 'two'
  const stale = await owner.get(path)
  expect(stale.status).toBe(200)
  expect(stale.headers.get('X-Doop-Picture-Stale')).toBe('1')
  expect(Buffer.from(await stale.arrayBuffer())).toEqual(png)
  expect((await owner.post(path, body)).status).toBe(400)
  const currentBuild = buildId
  buildId = ''
  const offline = await owner.get(path)
  expect(offline.status).toBe(200)
  expect(offline.headers.get('X-Doop-Picture-Stale')).toBe('1')
  buildId = currentBuild
  delay = true
  const started = Date.now(),
    probes = requests
  const batch = await Promise.all(Array.from({ length: 45 }, () => viewer.get(path)))
  expect(batch.every((r) => r.status === 200 && r.headers.get('X-Doop-Picture-Stale') === '1')).toBe(true)
  expect(Date.now() - started).toBeLessThan(1400)
  expect(requests - probes).toBe(1)
  delay = false
  expect((await owner.post(path, { ...body, buildId })).status).toBe(200)
  expect((await owner.get(path)).status).toBe(200)
})
