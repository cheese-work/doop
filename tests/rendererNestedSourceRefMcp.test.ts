import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SourceRef } from '../shared/types'
import { Client, startServer, type Server } from './harness.ts'

const PARENT_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 18,
  composable: 'Card',
  nodeId: 'Screen.kt:18:Card#0',
  parentNodeId: null,
  boundsPx: { left: 24, top: 112, right: 576, bottom: 284 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

const CHILD_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 22,
  composable: 'Text',
  nodeId: 'Screen.kt:22:Text#0',
  parentNodeId: PARENT_REF.nodeId,
  boundsPx: { left: 48, top: 140, right: 240, bottom: 180 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

interface McpResult {
  result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean }
}

async function callMcp(base: string, bearer: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  return (await res.json()) as McpResult
}

function toolJson<T>(res: McpResult): T {
  return JSON.parse(res.result?.content?.find((b) => b.type === 'text')?.text ?? '') as T
}

describe('nested sourceRef (parentNodeId) -> comment -> MCP readback', () => {
  let server: Server
  let owner: Client
  let secret = ''
  let canvasId = ''
  let frameId = ''

  beforeAll(async () => {
    server = await startServer()
    owner = new Client(server)
    await owner.signUp('layers-owner@test.dev', 'Owner')
    const canvas = (await (await owner.post('/api/canvases', { name: 'Nested layers' })).json()) as { id: string }
    canvasId = canvas.id
    const frame = (await (
      await owner.post(`/api/canvases/${canvasId}/frames`, {
        name: 'Screen',
        html: '<div class="preview">Placeholder</div>',
        x: 0,
        y: 0,
        width: 300,
        height: 400,
      })
    ).json()) as { id: string }
    frameId = frame.id
    secret = ((await (await owner.post('/api/agent-keys', { name: 'layers-mcp' })).json()) as { secret: string }).secret
  }, 240_000)

  afterAll(() => {
    server?.stop()
  })

  it('persists a nested sourceRef and returns the exact object over MCP', async () => {
    const saved = await owner.post(`/api/frames/${frameId}/comments`, {
      selector: '.preview',
      text: 'Tighten title spacing',
      x: 30,
      y: 75,
      sourceRef: CHILD_REF,
    })
    expect(saved.status).toBe(200)
    const created = (await saved.json()) as { id: string; sourceRef?: SourceRef }
    expect(created.sourceRef).toEqual(CHILD_REF)

    const read = await callMcp(server.base, secret, 'get_comments', { canvas_id: canvasId, frame_id: frameId })
    expect(read.result?.isError).toBeFalsy()
    const comments = toolJson<Array<{ id: string; sourceRef?: SourceRef }>>(read)
    expect(comments.find((c) => c.id === created.id)?.sourceRef).toEqual(CHILD_REF)
  }, 60_000)

  it('keeps a root ref (parentNodeId null) and rejects an empty parentNodeId', async () => {
    const root = await owner.post(`/api/frames/${frameId}/comments`, {
      selector: '.preview',
      text: 'Card padding',
      x: 10,
      y: 10,
      sourceRef: PARENT_REF,
    })
    expect(root.status).toBe(200)
    expect(((await root.json()) as { sourceRef?: SourceRef }).sourceRef).toEqual(PARENT_REF)

    const bad = await owner.post(`/api/frames/${frameId}/comments`, {
      text: 'bad parent',
      sourceRef: { ...CHILD_REF, parentNodeId: '' },
    })
    expect(bad.status).toBe(400)
  }, 60_000)
})
