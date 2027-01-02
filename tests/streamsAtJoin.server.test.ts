import { afterAll, beforeAll, expect, it } from 'vitest'
import WebSocket from 'ws'
import type { Canvas, Frame, ServerMessage } from '../shared/types'
import { Client, startServer, type Server } from './harness.ts'

let server: Server
let owner: Client

beforeAll(async () => {
  server = await startServer()
  owner = await new Client(server).signUp('streams-join@test.dev', 'Stream Owner')
}, 60_000)

afterAll(() => server?.stop())

/* RC-607: a tab that slept joins again in the middle of a stream. `frame:streaming` went out before it was back, so
   `init` has to say which frames are still being written, or a half design looks finished and can be approved. */
it('names the frames still streaming to a tab that joins', async () => {
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'Streams' })).json()
  const frame: Frame = await (
    await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Card', html: '<p>Card</p>' })
  ).json()
  const started = await owner.post(`/api/frames/${frame.id}/append`, { html_chunk: '<p>half', start: true })
  expect(started.status).toBe(200)
  const ws = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: owner.header() } })
  const messages: ServerMessage[] = []
  ws.on('message', (data) => messages.push(JSON.parse(String(data))))
  try {
    await new Promise<void>((resolve) => ws.once('open', resolve))
    ws.send(JSON.stringify({ type: 'join', canvasId: canvas.id, clientId: 'tab-a', name: 'Owner', kind: 'user' }))
    await expect.poll(() => messages.some((m) => m.type === 'init')).toBe(true)
    expect(messages.find((m) => m.type === 'init')).toMatchObject({
      streams: [{ frameId: frame.id, actor: { name: 'Stream Owner' } }],
    })
  } finally {
    ws.close()
  }
})
