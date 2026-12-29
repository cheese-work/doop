import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/* RC-715: a new build of a mounted screen leaves the frame's HTML as it was, so before/after is kept as the pictures
   browsers drew of it. Real server and HTTP; the upstream is a stub whose build id a "publish" advances. */
const MOUNT = '/api/mounts/apps/demo/main/'
const png = (tag: string) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)])
const BEFORE = png('before')
const AFTER = png('after')

let build = 'b1'
let upstream: HttpServer
let server: Server
let owner: Client
let canvasId: string
let pageId: string
let frameId: string
let key: string

beforeAll(async () => {
  upstream = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(req.url?.endsWith('meta.json') ? { buildId: build, screens: ['Home'] } : {}))
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  server = await startServer({ MOUNT_UPSTREAM_URL: url })
  owner = await new Client(server).signUp('shots@test.dev', 'Shots')
  const canvas = await (await owner.post('/api/canvases', { name: 'Shots' })).json()
  canvasId = canvas.id
  const frame = await (
    await owner.post(`/api/canvases/${canvasId}/frames`, { name: 'Home', width: 390, height: 844 })
  ).json()
  frameId = frame.id
  const html = `<!doctype html><html><head><meta name="doop-extension-mount" content="${MOUNT}"></head><body></body></html>`
  expect((await owner.patch(`/api/frames/${frameId}`, { html })).status).toBe(200)
  pageId = (await (await owner.get(`/api/canvases/${canvasId}`)).json()).pages[0].id
  key = (await (await owner.post('/api/agent-keys', { name: 'shots-agent' })).json()).secret
}, 70_000)

afterAll(async () => {
  await server?.stop()
  await new Promise((resolve) => upstream?.close(resolve))
})

const upload = (who: Client, body: Buffer, buildId: string, mountUrl = MOUNT) =>
  who.req(`/api/frames/${frameId}/mount-shots?${new URLSearchParams({ buildId, mountUrl })}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: new Uint8Array(body),
  })
const read = async () => (await owner.get(`/api/frames/${frameId}/mount-shots`)).json()
const bytes = (side: { png: string } | null) => side && Buffer.from(side.png, 'base64')

async function mcp(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = (await res.json()) as { result: { content: { type: string; text?: string; data?: string }[] } }
  return body.result.content
}

describe('before and after of a mounted screen', () => {
  let snapshotId: string

  it('says why there is nothing before any browser drew it', async () => {
    expect(await read()).toMatchObject({ changed: false, before: null, after: null })
    expect((await read()).reason).toContain('open the canvas')
    const [made] = await mcp('create_page_snapshot', {
      canvas_id: canvasId,
      page_id: pageId,
      name: 'start',
      agent_name: 'shots-agent',
    })
    snapshotId = JSON.parse(made!.text!).snapshot.id
  })

  it('refuses a picture that is not a PNG, or of a mount the frame does not show', async () => {
    expect((await upload(owner, Buffer.from('<html>'), 'b1')).status).toBe(400)
    expect((await upload(owner, BEFORE, 'b1', '/api/mounts/apps/demo/other/')).status).toBe(409)
    const stranger = await new Client(server).signUp('stranger@test.dev', 'Stranger')
    expect((await upload(stranger, BEFORE, 'b1')).status).toBe(403)
  })

  it('keeps the first picture of a build, so a later one of the same build does not replace it', async () => {
    expect((await upload(owner, BEFORE, 'b1')).status).toBe(200)
    expect((await upload(owner, png('later'), 'b1')).status).toBe(200)
    const state = await read()
    expect(state).toMatchObject({ changed: false, before: null })
    expect(bytes(state.after)).toEqual(BEFORE)
  })

  it('does not compare a changed mount screen as unchanged', async () => {
    build = 'b2'
    const state = await read()
    expect(state).toMatchObject({ changed: true, after: null, change: 'build b2 published' })
    expect(bytes(state.before)).toEqual(BEFORE)
    expect(state.reason).toContain('No browser has drawn')
    /* the html is the same marker, so the page diff must say it did not look at the pixels */
    const [diff] = await mcp('compare_page_snapshots', {
      canvas_id: canvasId,
      snapshot_id: snapshotId,
      agent_name: 'shots-agent',
    })
    expect(JSON.parse(diff!.text!)).toMatchObject({ changed: [], mountScreensNotCompared: [frameId] })
  })

  it('shows both sides once a browser draws the new build, to people and through MCP', async () => {
    expect((await upload(owner, AFTER, 'b2')).status).toBe(200)
    const state = await read()
    expect(state).toMatchObject({ changed: true, change: 'build b2 published' })
    expect(bytes(state.before)).toEqual(BEFORE)
    expect(bytes(state.after)).toEqual(AFTER)
    expect(state.after.takenAt).toBeGreaterThanOrEqual(state.before.takenAt)

    const content = await mcp('compare_mount_screen', { frame_id: frameId })
    expect(content.filter((c) => c.type === 'image').map((c) => Buffer.from(c.data!, 'base64'))).toEqual([
      BEFORE,
      AFTER,
    ])
    expect(content[0]!.text).toContain('build b2 published')
  })
})
