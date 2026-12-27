import { createServer } from 'node:http'
import { afterAll, beforeAll, expect, it } from 'vitest'
import sharp from 'sharp'
import { Client, startServer, type Server } from './harness.ts'
import { mountMarkerHtml } from '../shared/mountApps.ts'

let server: Server
let buildId = 'one'
let requests = 0
let delay = false
const sha = 'a'.repeat(40)
const upstream = createServer((_req, res) => {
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

it('stores an editor PNG, enforces frame access, rejects invalid bytes and old builds, and replaces old pictures', async () => {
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
  expect((await owner.post(path, body)).status).toBe(200)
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
