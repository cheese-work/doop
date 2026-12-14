import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

/* Pin as reference on a live mount frame: its own document is only a pointer to a page, so the reference
   holds the uploaded snapshot instead. Real server, real HTTP, as in access.test.ts. */
let server: Server
let owner: Client
let canvasId: string
let frameId: string
let assetPath: string

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const MOUNT_HTML =
  '<!doctype html><html><head><meta name="doop-extension-mount" content="https://x.test/m"></head><body></body></html>'

beforeAll(async () => {
  server = await startServer()
  owner = new Client(server)
  await owner.signUp('mount-owner@test.dev', 'Owner')
  canvasId = (await (await owner.post('/api/canvases', { name: 'Mounts' })).json()).id
  const frame = await (
    await owner.post(`/api/canvases/${canvasId}/frames`, { name: 'Live', width: 320, height: 200 })
  ).json()
  frameId = frame.id
  expect((await owner.patch(`/api/frames/${frameId}`, { html: MOUNT_HTML })).status).toBe(200)
  const upload = await owner.req(`/api/canvases/${canvasId}/assets`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: PNG,
  })
  const asset = await upload.json()
  expect(upload.status, JSON.stringify(asset)).toBe(200)
  assetPath = new URL(asset.url).pathname
}, 70_000)

afterAll(() => server?.stop())

describe('pinning a live mount as a reference', () => {
  it('rejects a snapshot that is not one of this server’s uploads', async () => {
    for (const snapshotUrl of [
      'https://evil.test/steal.png',
      '/a/x/../../etc.png',
      'javascript:alert(1)',
      '/a/abc.html',
    ]) {
      const res = await owner.post(`/api/canvases/${canvasId}/references`, { frameId, snapshotUrl })
      expect(res.status, snapshotUrl).toBe(400)
    }
  })

  it('pins the uploaded snapshot in place of the mount stub, by path only', async () => {
    const res = await owner.post(`/api/canvases/${canvasId}/references`, {
      frameId,
      snapshotUrl: `https://elsewhere.test${assetPath}`,
    })
    const ref = await res.json()
    expect(res.status, JSON.stringify(ref)).toBe(200)
    expect(ref.html).toContain(`<img src="${assetPath}" width="320" height="200"`)
    expect(ref.html).not.toContain('doop-extension-mount')
    expect(ref.html).not.toContain('elsewhere.test')
  })

  it('is not pinned twice in the same state', async () => {
    const res = await owner.post(`/api/canvases/${canvasId}/references`, { frameId, snapshotUrl: assetPath })
    expect(res.status).toBe(400)
  })

  it('keeps the mount document through comment, archive and restore', async () => {
    const comment = await owner.post(`/api/frames/${frameId}/comments`, {
      selector: 'body',
      snippet: '',
      text: 'Review this screen',
    })
    expect(comment.status).toBe(200)
    const archived = await owner.post(`/api/canvases/${canvasId}/frames/archive`, { frameIds: [frameId] })
    expect(archived.status).toBe(200)
    const restored = await owner.post(`/api/frames/${frameId}/unarchive`, {})
    expect(restored.status).toBe(200)
    const canvas = await (await owner.get(`/api/canvases/${canvasId}`)).json()
    expect(canvas.frames.find((frame: { id: string }) => frame.id === frameId).html).toBe(MOUNT_HTML)
  })
})
