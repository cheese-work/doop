import { afterAll, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import type { Frame } from '../shared/types.ts'

const HTML = '<!doctype html><html><body><p>Account setup</p></body></html>'
const MOUNT = '<meta name="doop-mount" content="/api/mounts/apps/sa004/release/?screen=Sa004Premium">'
let server: Server | undefined

afterAll(async () => server?.stop())

async function createByMcp(base: string, key: string, args: Record<string, unknown>) {
  const response = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'create_frame', arguments: { ...args, agent_name: 'Tester' } },
    }),
  })
  expect(response.status).toBe(200)
  const body = (await response.json()) as { result: { isError?: boolean; content: { text: string }[] } }
  return body.result
}

it('refuses a cold cross-page mount canvas and persists a reason across restart', async () => {
  server = await startServer()
  const browser = new Client(server)
  const email = 'mount-policy@test.dev'
  await browser.signUp(email, 'Editor')
  const { id: canvas_id, pages } = (await (await browser.post('/api/canvases', { name: 'Mount policy' })).json()) as {
    id: string
    pages: { id: string; name: string }[]
  }
  const pageId = 'new-designs'
  const added = await browser.put(`/api/canvases/${canvas_id}/pages`, {
    expectedPages: pages,
    pages: [...pages, { id: pageId, name: 'New designs' }],
  })
  expect(added.ok).toBe(true)
  const mount = await browser.post(`/api/canvases/${canvas_id}/frames`, { name: 'Premium', html: MOUNT })
  expect(mount.ok).toBe(true)
  const { secret } = (await (await browser.post('/api/agent-keys', { name: 'mcp' })).json()) as { secret: string }

  await server.stop({ keepData: true })
  server = await startServer({}, server.dataDir)
  const input = { canvas_id, pageId, name: 'Account setup', html: HTML }
  const refused = await createByMcp(server.base, secret, input)
  expect(refused.isError).toBe(true)
  expect(refused.content[0]?.text).toContain('@Preview')
  const allowed = await createByMcp(server.base, secret, {
    ...input,
    name: 'Notes',
    non_screen_reason: 'Internal notes',
  })
  expect(allowed.isError).toBeFalsy()

  await server.stop({ keepData: true })
  server = await startServer({}, server.dataDir)
  const reconnected = new Client(server)
  await reconnected.post('/api/auth/sign-in/email', { email, password: 'password12345' })
  const result = await reconnected.get(`/api/canvases/${canvas_id}`)
  expect(result.ok).toBe(true)
  const { frames } = (await result.json()) as { frames: Frame[] }
  expect(frames.map((frame) => frame.name).sort()).toEqual(['Notes', 'Premium'])
  expect(frames.find((frame) => frame.name === 'Notes')?.nonScreenReason).toBe('Internal notes')
}, 70_000)
