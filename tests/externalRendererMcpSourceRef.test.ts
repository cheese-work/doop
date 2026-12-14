import { createServer } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import { createExternalRendererBridgeClient, resolveSourceAtDisplayPoint } from '../src/lib/externalRendererBridge.ts'
import {
  EXTERNAL_RENDERER_SCHEMA_VERSION,
  type RenderResponse,
  type SourceRef,
} from '../src/lib/externalRendererContract.ts'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const CARD_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 18,
  composable: 'BurstCard',
  nodeId: 'Screen.kt:18:BurstCard#0',
  boundsPx: { left: 24, top: 112, right: 576, bottom: 284 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

const TEXT_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 22,
  composable: 'Text',
  nodeId: 'Screen.kt:22:Text#0',
  boundsPx: { left: 48, top: 140, right: 240, bottom: 180 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

const MOCK_RENDER: RenderResponse = {
  schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
  commitSha: 'cffcd927651d4d967a5b63d91cabed8ac8676c3c',
  dirtyTree: false,
  previewId: 'com.example.ui.ScreenKt.BurstScreenPreview',
  themeMode: 'light',
  imageWidthPx: 600,
  imageHeightPx: 800,
  renderPngBase64: PNG_B64,
  sourceRefs: [CARD_REF, TEXT_REF],
  telemetry: {
    schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
    syncMs: 12,
    psiScanMs: 8,
    compileMs: 120,
    layoutlibRenderMs: 14,
    totalReloadMs: 154,
    overrideFastPathMs: null,
    lintMs: 4,
    heapUsedMb: 96,
    moduleCount: 1,
    uiLocCount: 120,
    cacheHit: true,
    coalescedCount: 0,
    conflictCount: 0,
  },
}

interface McpToolCallResult {
  result?: {
    content?: Array<{ type: string; text?: string }>
    isError?: boolean
  }
  error?: { code: number; message: string }
}

async function callMcp(
  baseUrl: string,
  bearer: string,
  method: string,
  params: Record<string, unknown>,
): Promise<{ status: number; body: McpToolCallResult; wwwAuthenticate: string | null }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const body = (await res.json()) as McpToolCallResult
  return { status: res.status, body, wwwAuthenticate: res.headers.get('www-authenticate') }
}

function parseMcpToolJson<T>(res: McpToolCallResult): T {
  const raw = res.result?.content?.find((b) => b.type === 'text')?.text ?? ''
  return JSON.parse(raw) as T
}

describe('externalRendererBridge hit-test -> sourceRef persistence -> MCP readback with agentKeys auth', () => {
  let server: Server
  let workerUrl = ''
  let closeWorker: () => Promise<void>
  let owner: Client
  let stranger: Client
  let ownerKeySecret = ''
  let strangerKeySecret = ''
  let canvasId = ''
  let frameId = ''

  beforeAll(async () => {
    const srv = createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/render') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(MOCK_RENDER))
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not found' }))
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    const addr = srv.address()
    if (!addr || typeof addr === 'string') throw new Error('failed to bind mock worker')
    workerUrl = `http://127.0.0.1:${addr.port}`
    closeWorker = () => new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())))

    server = await startServer()
    owner = new Client(server)
    stranger = new Client(server)
    await owner.signUp('external-renderer-owner@test.dev', 'Owner')
    await stranger.signUp('external-renderer-stranger@test.dev', 'Stranger')

    const createdCanvas = await (await owner.post('/api/canvases', { name: 'Native Preview' })).json()
    canvasId = (createdCanvas as { id: string }).id
    const createdFrame = await (
      await owner.post(`/api/canvases/${canvasId}/frames`, {
        name: 'BurstScreen',
        html: '<div class="preview">Placeholder</div>',
        x: 0,
        y: 0,
        width: 300,
        height: 400,
      })
    ).json()
    frameId = (createdFrame as { id: string }).id

    const ownerKey = (await (await owner.post('/api/agent-keys', { name: 'external-renderer-mcp' })).json()) as {
      secret: string
    }
    const strangerKey = (await (await stranger.post('/api/agent-keys', { name: 'stranger-mcp' })).json()) as {
      secret: string
    }
    ownerKeySecret = ownerKey.secret
    strangerKeySecret = strangerKey.secret
  }, 70_000)

  afterAll(async () => {
    server?.stop()
    await closeWorker?.()
  })

  it('persists scaled hit-test sourceRef across server reboot, preserves legacy HTML comments, and enforces agentKeys auth', async () => {
    const client = createExternalRendererBridgeClient({ baseUrl: workerUrl })
    const rendered = await client.render({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      previewId: MOCK_RENDER.previewId,
      themeMode: 'light',
      changedFiles: [CARD_REF.file],
    })

    // 2x scaled display (300x400 -> 600x800): hit inner Text and miss out-of-range point.
    const hit = resolveSourceAtDisplayPoint(
      30,
      75,
      300,
      400,
      rendered.sourceRefs,
      rendered.imageWidthPx,
      rendered.imageHeightPx,
    )
    expect(hit).toEqual(TEXT_REF)
    expect(
      resolveSourceAtDisplayPoint(-1, 10, 300, 400, rendered.sourceRefs, rendered.imageWidthPx, rendered.imageHeightPx),
    ).toBeNull()

    // 1. Invalid sourceRef payload is rejected fail-closed with 400.
    const invalidRes = await owner.post(`/api/frames/${frameId}/comments`, {
      text: 'bad source ref',
      sourceRef: { ...TEXT_REF, line: 0 },
    })
    expect(invalidRes.status).toBe(400)

    // 2. Persist a sourceRef comment via REST and a legacy HTML/DOM comment without sourceRef.
    const restRes = await owner.post(`/api/frames/${frameId}/comments`, {
      selector: '.preview',
      text: 'Tighten title spacing',
      x: 30,
      y: 75,
      sourceRef: hit,
    })
    expect(restRes.status).toBe(200)
    const restComment = (await restRes.json()) as { id: string; sourceRef?: SourceRef }
    expect(restComment.sourceRef).toEqual(TEXT_REF)

    const legacyRes = await owner.post(`/api/frames/${frameId}/comments`, {
      selector: '.preview',
      text: 'Legacy DOM note',
      x: 10,
      y: 10,
    })
    expect(legacyRes.status).toBe(200)
    const legacyComment = (await legacyRes.json()) as { id: string; sourceRef?: SourceRef }
    expect(legacyComment.sourceRef).toBeUndefined()

    // 3. Create a sourceRef comment over MCP using owner's valid agentKey.
    const mcpAdd = await callMcp(server.base, ownerKeySecret, 'tools/call', {
      name: 'add_comment',
      arguments: {
        canvas_id: canvasId,
        frame_id: frameId,
        text: 'Card padding check',
        x: 200,
        y: 120,
        sourceRef: CARD_REF,
        agent_name: 'Reviewer',
      },
    })
    expect(mcpAdd.status).toBe(200)
    expect(mcpAdd.body.result?.isError).toBeFalsy()
    const mcpCreated = parseMcpToolJson<{ id: string; sourceRef?: SourceRef }>(mcpAdd.body)
    expect(mcpCreated.sourceRef).toEqual(CARD_REF)

    // 4. Reply inherits root sourceRef.
    const mcpReply = await callMcp(server.base, ownerKeySecret, 'tools/call', {
      name: 'reply_to_comment',
      arguments: {
        canvas_id: canvasId,
        comment_id: restComment.id,
        text: 'Verified at Screen.kt:22',
        agent_name: 'Reviewer',
      },
    })
    expect(mcpReply.status).toBe(200)
    expect(mcpReply.body.result?.isError).toBeFalsy()
    const replyComment = parseMcpToolJson<{ id: string; parentId?: string; sourceRef?: SourceRef }>(mcpReply.body)
    expect(replyComment.parentId).toBe(restComment.id)
    expect(replyComment.sourceRef).toEqual(TEXT_REF)

    // 5. Negative auth controls: invalid agent key -> 401; stranger key -> canvas access denied.
    const badKey = await callMcp(server.base, 'dpk_00000000000000000000000000000000', 'tools/call', {
      name: 'get_comments',
      arguments: { canvas_id: canvasId },
    })
    expect(badKey.status).toBe(401)
    expect(badKey.wwwAuthenticate).toBeNull()

    const strangerRead = await callMcp(server.base, strangerKeySecret, 'tools/call', {
      name: 'get_comments',
      arguments: { canvas_id: canvasId },
    })
    expect(strangerRead.status).toBe(200)
    expect(strangerRead.body.result?.isError).toBe(true)
    expect(strangerRead.body.result?.content?.[0]?.text).toContain(`no canvas with id ${canvasId}`)

    // 6. Reboot the server on the same PGlite dataDir to verify durable DB persistence & hydration.
    const dataDir = server.dataDir
    server.stop({ keepData: true })
    await server.stopped
    server = await startServer({}, dataDir)

    const mcpRead = await callMcp(server.base, ownerKeySecret, 'tools/call', {
      name: 'get_comments',
      arguments: { canvas_id: canvasId, frame_id: frameId },
    })
    expect(mcpRead.status).toBe(200)
    expect(mcpRead.body.result?.isError).toBeFalsy()
    const comments = parseMcpToolJson<Array<{ id: string; text: string; sourceRef?: SourceRef }>>(mcpRead.body)

    const byId = new Map(comments.map((c) => [c.id, c]))
    expect(byId.get(restComment.id)?.sourceRef).toEqual(TEXT_REF)
    expect(byId.get(mcpCreated.id)?.sourceRef).toEqual(CARD_REF)
    expect(byId.get(replyComment.id)?.sourceRef).toEqual(TEXT_REF)
    expect(byId.get(legacyComment.id)).toBeDefined()
    expect(byId.get(legacyComment.id)?.sourceRef).toBeUndefined()
  }, 60_000)
})
