import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import {
  ExternalRendererBridgeError,
  createExternalRendererBridgeClient,
  resolveSourceAtDisplayPoint,
} from '../src/lib/externalRendererBridge.ts'
import { EXTERNAL_RENDERER_SCHEMA_VERSION, type SourceRef } from '../src/lib/externalRendererContract.ts'

const WORKER_URL = process.env.EXTERNAL_RENDERER_WORKER_URL?.trim() ?? ''
const TARGET_FILE_SHA256 = process.env.EXTERNAL_RENDERER_TARGET_FILE_SHA256?.trim() ?? ''
const PREVIEW_ID = 'com.example.ui.ScreenKt.BurstScreen'
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

interface McpToolCallResult {
  result?: {
    content?: Array<{ type: string; text?: string }>
    isError?: boolean
  }
  error?: { code: number; message: string }
}

function assertValidPngBase64(b64: string): Buffer {
  const buf = Buffer.from(b64, 'base64')
  expect(buf.length).toBeGreaterThan(24)
  expect(buf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
  return buf
}

async function callMcp(
  baseUrl: string,
  bearer: string,
  method: string,
  params: Record<string, unknown>,
): Promise<{ status: number; body: McpToolCallResult }> {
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
  return { status: res.status, body }
}

function parseMcpToolJson<T>(res: McpToolCallResult): T {
  const raw = res.result?.content?.find((b) => b.type === 'text')?.text ?? ''
  return JSON.parse(raw) as T
}

const describeLive = WORKER_URL ? describe : describe.skip

describeLive('live non-root Docker external-renderer-worker <-> externalRendererBridge E2E', () => {
  let server: Server
  let owner: Client
  let ownerKeySecret = ''
  let canvasId = ''
  let frameId = ''

  beforeAll(async () => {
    server = await startServer()
    owner = new Client(server)
    await owner.signUp('external-renderer-live-e2e@test.dev', 'Live E2E Owner')

    const createdCanvas = (await (await owner.post('/api/canvases', { name: 'Live Compose E2E' })).json()) as {
      id: string
    }
    canvasId = createdCanvas.id

    const createdFrame = (await (
      await owner.post(`/api/canvases/${canvasId}/frames`, {
        name: 'BurstScreen',
        html: '<div class="preview">Compose Frame</div>',
        x: 0,
        y: 0,
        width: 300,
        height: 400,
      })
    ).json()) as { id: string }
    frameId = createdFrame.id

    const key = (await (await owner.post('/api/agent-keys', { name: 'external-renderer-e2e-mcp' })).json()) as {
      secret: string
    }
    ownerKeySecret = key.secret
  }, 70_000)

  afterAll(async () => {
    await server?.stop()
  })

  it('proves health, tokens, light/dark render + MCP sourceRef, sub-second override + rejections, and proof export', async () => {
    expect(TARGET_FILE_SHA256).toMatch(/^[0-9a-f]{64}$/)
    const client = createExternalRendererBridgeClient({ baseUrl: WORKER_URL, timeoutMs: 30_000 })

    // 1. GET /health and GET /tokens
    const health = await client.health()
    expect(health.schemaVersion).toBe(EXTERNAL_RENDERER_SCHEMA_VERSION)
    expect(health.status).toBe('ok')
    expect(health.irPluginEnabled).toBe(true)
    expect(health.nonRootUid).toBe(1000)

    const tokens = await client.getTokens()
    expect(tokens.schemaVersion).toBe(EXTERNAL_RENDERER_SCHEMA_VERSION)
    expect(tokens.schemes.light.primary).toBe('#2457A7')
    expect(tokens.schemes.dark.primary).toBe('#AAC7FF')
    expect(tokens.spacingDp.BannerSpacing).toBe(8)
    expect(tokens.cornerRadiusDp.BannerCornerRadius).toBe(4)

    // 2. POST /render Light + Dark -> scaled hit-test -> REST comment -> MCP readback
    const renderLight = await client.render({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      previewId: PREVIEW_ID,
      themeMode: 'light',
      changedFiles: ['Screen.kt'],
    })
    expect(renderLight.dirtyTree).toBe(false)
    expect(renderLight.commitSha).toMatch(/^[0-9a-f]{40}$/)
    assertValidPngBase64(renderLight.renderPngBase64)
    expect(renderLight.sourceRefs.length).toBeGreaterThanOrEqual(7)
    expect(renderLight.telemetry.psiScanMs).toBeGreaterThan(0)
    expect(renderLight.telemetry.syncMs).not.toBeNull()
    expect(renderLight.telemetry.totalReloadMs).toBeGreaterThanOrEqual(renderLight.telemetry.syncMs!)

    const renderDark = await client.render({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      previewId: PREVIEW_ID,
      themeMode: 'dark',
      changedFiles: [],
    })
    expect(renderDark.telemetry.cacheHit).toBe(true)
    const darkBaselinePng = assertValidPngBase64(renderDark.renderPngBase64)

    const leaf = renderLight.sourceRefs.find(
      (ref) => ref.file === 'Screen.kt' && ref.composable === 'Text' && ref.line === 17,
    )
    expect(leaf).toBeDefined()
    const displayW = Math.max(1, Math.floor(renderLight.imageWidthPx / 2))
    const displayH = Math.max(1, Math.floor(renderLight.imageHeightPx / 2))
    const centerImgX = Math.floor((leaf!.boundsPx.left + leaf!.boundsPx.right) / 2)
    const centerImgY = Math.floor((leaf!.boundsPx.top + leaf!.boundsPx.bottom) / 2)
    const displayX = Math.floor((centerImgX * displayW) / renderLight.imageWidthPx)
    const displayY = Math.floor((centerImgY * displayH) / renderLight.imageHeightPx)

    const hit = resolveSourceAtDisplayPoint(
      displayX,
      displayY,
      displayW,
      displayH,
      renderLight.sourceRefs,
      renderLight.imageWidthPx,
      renderLight.imageHeightPx,
    )
    expect(hit).toEqual(leaf)

    const restCommentRes = await owner.post(`/api/frames/${frameId}/comments`, {
      selector: '.preview',
      text: 'Verify headline spacing',
      x: displayX,
      y: displayY,
      sourceRef: hit,
    })
    expect(restCommentRes.status).toBe(200)
    const createdComment = (await restCommentRes.json()) as { id: string; sourceRef?: SourceRef }
    expect(createdComment.sourceRef).toEqual(leaf)

    const mcpRead = await callMcp(server.base, ownerKeySecret, 'tools/call', {
      name: 'get_comments',
      arguments: { canvas_id: canvasId, frame_id: frameId },
    })
    expect(mcpRead.status).toBe(200)
    expect(mcpRead.body.result?.isError).toBeFalsy()
    const mcpComments = parseMcpToolJson<Array<{ id: string; sourceRef?: SourceRef }>>(mcpRead.body)
    expect(mcpComments.find((c) => c.id === createdComment.id)?.sourceRef).toEqual(leaf)

    // 3. POST /proof/export on clean committed HEAD + mismatched-SHA negative control (409)
    const cleanProofA = await client.exportProof({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      baseSha: renderLight.commitSha,
      prHeadSha: renderLight.commitSha,
      previewIds: [PREVIEW_ID],
      themeModes: ['light', 'dark'],
    })
    const cleanProofB = await client.exportProof({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      baseSha: renderLight.commitSha,
      prHeadSha: renderLight.commitSha,
      previewIds: [PREVIEW_ID],
      themeModes: ['light', 'dark'],
    })
    expect(cleanProofA.dirtyTree).toBe(false)
    expect(cleanProofA.frames).toHaveLength(2)
    expect(cleanProofA.manifestSha256).toBe(cleanProofB.manifestSha256)

    await expect(
      client.exportProof({
        schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
        baseSha: renderLight.commitSha,
        prHeadSha: '0'.repeat(40),
        previewIds: [PREVIEW_ID],
        themeModes: ['light'],
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof ExternalRendererBridgeError && err.httpStatus === 409)

    // 4. POST /override on OWNED target (< 1000ms) + fresh /render parity + fail-closed 409 / 422
    const applied = await client.applyOverride({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      nodeId: 'Screen.kt:16:Column#1',
      file: 'Screen.kt',
      property: 'padding',
      value: '24.dp',
      expectedSha256: TARGET_FILE_SHA256,
    })
    expect(applied.ok).toBe(true)
    if (!applied.ok) throw new Error('expected OWNED override to succeed')
    expect(applied.response.patchOutcome).toBe('OWNED')
    expect(applied.response.overrideFastPathMs).not.toBeNull()
    expect(applied.response.overrideFastPathMs!).toBeLessThan(1000)
    expect(applied.response.updatedSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(applied.response.updatedSha256).not.toBe(TARGET_FILE_SHA256)
    const overriddenPng = assertValidPngBase64(applied.response.renderPngBase64!)
    expect(overriddenPng.equals(darkBaselinePng)).toBe(false)

    const freshAfterOverride = await client.render({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      previewId: PREVIEW_ID,
      themeMode: 'dark',
      changedFiles: [],
    })
    expect(freshAfterOverride.dirtyTree).toBe(true)
    expect(assertValidPngBase64(freshAfterOverride.renderPngBase64).equals(overriddenPng)).toBe(true)

    const staleRejected = await client.applyOverride({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      nodeId: 'Screen.kt:16:Column#1',
      file: 'Screen.kt',
      property: 'padding',
      value: '32.dp',
      expectedSha256: TARGET_FILE_SHA256,
    })
    expect(staleRejected.ok).toBe(false)
    if (staleRejected.ok) throw new Error('expected stale SHA rejection')
    expect(staleRejected.badge.httpStatus).toBe(409)
    expect(staleRejected.badge.patchOutcome).toBe('CONFLICT_SHA_MISMATCH')

    const computedRejected = await client.applyOverride({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      nodeId: 'Screen.kt:16:Column#1',
      file: 'Screen.kt',
      property: 'padding',
      value: 'if (wide) 16.dp else 8.dp',
      expectedSha256: applied.response.updatedSha256!,
    })
    expect(computedRejected.ok).toBe(false)
    if (computedRejected.ok) throw new Error('expected COMPUTED rejection')
    expect(computedRejected.badge.httpStatus).toBe(422)
    expect(computedRejected.badge.patchOutcome).toBe('COMPUTED')

    const freshAfterRejections = await client.render({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      previewId: PREVIEW_ID,
      themeMode: 'dark',
      changedFiles: [],
    })
    expect(assertValidPngBase64(freshAfterRejections.renderPngBase64).equals(overriddenPng)).toBe(true)

    // 5. Dirty working tree after override -> POST /proof/export fails closed with 409
    await expect(
      client.exportProof({
        schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
        baseSha: renderLight.commitSha,
        prHeadSha: renderLight.commitSha,
        previewIds: [PREVIEW_ID],
        themeModes: ['light'],
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof ExternalRendererBridgeError && err.httpStatus === 409)
  }, 120_000)
})
