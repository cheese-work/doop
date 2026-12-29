import { beforeAll, afterAll, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
let server: Server
beforeAll(async () => {
  server = await startServer({ ADMIN_EMAILS: 'perf-admin@test.dev' })
}, 70000)
afterAll(async () => {
  await server?.stop()
})
it('records only bounded numeric performance data, denies anonymous writes and non-admin reads', async () => {
  const member = await new Client(server).signUp('perf-member@test.dev', 'Private Name')
  const admin = await new Client(server).signUp('perf-admin@test.dev', 'Admin')
  expect((await fetch(server.base + '/api/performance', { method: 'POST' })).status).toBe(401)
  expect(
    (
      await member.post('/api/performance', {
        kind: 'load',
        rows: { visible: 44, pictures: 0, grey: 44, firstPictureMs: 123 },
      })
    ).status,
  ).toBe(204)
  expect((await member.post('/api/performance', { kind: 'Private Name', rows: { visible: 1 } })).status).toBe(400)
  expect((await member.post('/api/performance', { kind: 'load', rows: { privateContent: 123 } })).status).toBe(400)
  expect((await member.post('/api/performance', { kind: 'load', rows: { visible: -1 } })).status).toBe(400)
  expect((await member.get('/api/admin/performance')).status).toBe(404)
  const response = await admin.get('/api/admin/performance')
  expect(response.status).toBe(200)
  const text = await response.text()
  expect(text).toContain('firstPictureMs')
  expect(text).not.toContain('Private Name')
  expect(text).not.toContain('perf-member')
  const dataDir = server.dataDir
  await server.stop({ keepData: true })
  server = await startServer({ ADMIN_EMAILS: 'perf-admin@test.dev' }, dataDir)
  const reconnected = new Client(server)
  reconnected.cookies = admin.cookies
  const persisted = await reconnected.get('/api/admin/performance')
  expect(persisted.status).toBe(200)
  expect(await persisted.json()).toEqual(JSON.parse(text))
})
