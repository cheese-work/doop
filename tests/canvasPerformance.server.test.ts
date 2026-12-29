import { beforeAll, afterAll, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
const adminEmails = 'perf-admin@test.dev,perf-admin-reader@test.dev'
let server: Server
beforeAll(async () => {
  server = await startServer({ ADMIN_EMAILS: adminEmails })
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
  server = await startServer({ ADMIN_EMAILS: adminEmails, DOOP_BUILD: '20261229-0930' }, dataDir)
  const reconnected = new Client(server)
  reconnected.cookies = admin.cookies
  const persisted = await reconnected.get('/api/admin/performance')
  expect(persisted.status).toBe(200)
  expect(await persisted.json()).toEqual(JSON.parse(text))
})

async function withMcp(user: Client, run: (client: McpClient) => Promise<void>) {
  const { secret } = await (await user.post('/api/agent-keys', { name: 'performance-fixture' })).json()
  const client = new McpClient({ name: 'performance-test', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', server.base), {
    requestInit: { headers: { Authorization: `Bearer ${secret}` } },
  })
  await client.connect(transport)
  try {
    await run(client)
  } finally {
    await client.close()
  }
}

it('limits MCP performance aggregates and build discovery to admins and explicitly granted accounts', async () => {
  const admin = await new Client(server).signUp('perf-admin-reader@test.dev', 'Reader')
  const reader = await new Client(server).signUp('perf-reader@test.dev', 'Cheese')
  const member = await new Client(server).signUp('perf-member-reader@test.dev', 'Cheese')
  const {
    user: { id: readerId },
  } = await (await reader.get('/api/auth/get-session')).json()
  expect(readerId).toEqual(expect.any(String))
  for (const bootMs of [90, 30, 10, 50]) {
    expect((await member.post('/api/performance', { kind: 'screen', rows: { bootMs } })).status).toBe(204)
  }
  expect((await member.post('/api/performance', { kind: 'pan', rows: { frames: 30, durationMs: 500 } })).status).toBe(
    204,
  )
  const { version: build } = await (await fetch(server.base + '/healthz')).json()
  const url = new URL('/mcp', server.base)
  const name = 'get_canvas_performance'
  const anonymous = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { build } } }),
  })
  expect(anonymous.status).toBe(401)

  await withMcp(reader, async (client) => {
    expect((await client.callTool({ name, arguments: { build } })).isError).toBe(true)
  })

  const dataDir = server.dataDir
  await server.stop({ keepData: true })
  server = await startServer(
    { ADMIN_EMAILS: adminEmails, CANVAS_PERFORMANCE_READER_IDS: readerId, DOOP_BUILD: '20261229-0931' },
    dataDir,
  )
  const { version: nextBuild } = await (await fetch(server.base + '/healthz')).json()
  expect(nextBuild).not.toBe(build)
  expect((await member.post('/api/performance', { kind: 'screen', rows: { bootMs: 20 } })).status).toBe(204)

  expect((await reader.get('/api/admin/performance')).status).toBe(404)
  expect((await reader.get('/api/admin/stats')).status).toBe(404)
  expect((await admin.get('/api/admin/stats')).status).toBe(200)

  for (const user of [reader, member, admin]) {
    await withMcp(user, async (client) => {
      const tool = (await client.listTools()).tools.find((tool) => tool.name === name)
      expect(tool?.annotations?.readOnlyHint).toBe(true)
      const result = await client.callTool({ name, arguments: { build } })
      const discovery = await client.callTool({ name, arguments: {} })
      if (user === member) {
        expect(result.isError).toBe(true)
        expect(discovery.isError).toBe(true)
        for (const refusal of [result, discovery]) {
          expect(refusal.content).toEqual([
            {
              type: 'text',
              text: expect.stringContaining('requires instance admin or canvas performance read access'),
            },
          ])
        }
        return
      }
      expect(discovery.isError).not.toBe(true)
      const [available] = discovery.content as { text: string }[]
      const { builds } = JSON.parse(available!.text)
      expect(builds).toEqual(expect.arrayContaining([build, nextBuild]))
      expect(builds.every((label: unknown) => typeof label === 'string')).toBe(true)
      expect(JSON.parse(available!.text)).toEqual({ builds })
      expect(result.isError).not.toBe(true)
      expect(result.content).toEqual([{ type: 'text', text: expect.any(String) }])
      const [aggregate] = result.content as { text: string }[]
      expect(JSON.parse(aggregate!.text)).toEqual({
        build,
        metrics: {
          'screen.bootMs': { count: 4, median: 40, p95: 90 },
          'pan.frames': { count: 1, median: 30, p95: 30 },
          'pan.durationMs': { count: 1, median: 500, p95: 500 },
          'pan.fps': { count: 1, median: 60, p95: 60 },
        },
      })
      const other = await client.callTool({ name, arguments: { build: '0.0.0-20000101-0000' } })
      const [empty] = other.content as { text: string }[]
      expect(JSON.parse(empty!.text)).toEqual({ build: '0.0.0-20000101-0000', metrics: {} })
    })
  }
})
