import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  EXTERNAL_RENDERER_MAX_REQUEST_BYTES,
  EXTERNAL_RENDERER_MAX_RESPONSE_BYTES,
  ExternalRendererError,
  forwardExternalRendererRequest,
  isBlockedRendererIp,
  parseAllowedRendererHost,
  validateRendererOrigin,
} from '../server/externalRenderer.ts'
import { RENDERER_SCHEMA_VERSION } from '../src/lib/api.ts'
import { stubEnv, unstubAllEnvs } from './envStub.ts'
import { Client, freePort, startServer, type Server } from './harness.ts'

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

interface RecordedWorkerCall {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: string
}

async function readStreamText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

afterEach(unstubAllEnvs)

describe('server/externalRenderer transport & SSRF validation', () => {
  it('validates strict HTTP(S) origins and exact allowlist entries', () => {
    expect(() => validateRendererOrigin('ftp://127.0.0.1:8787', ['127.0.0.1:8787'])).toThrow(ExternalRendererError)
    expect(() => validateRendererOrigin('http://user:pass@127.0.0.1:8787', ['127.0.0.1:8787'])).toThrow(
      ExternalRendererError,
    )
    expect(() => validateRendererOrigin('http://127.0.0.1:8787/subpath', ['127.0.0.1:8787'])).toThrow(
      ExternalRendererError,
    )
    expect(() => validateRendererOrigin('http://127.0.0.1:8787/?x=1', ['127.0.0.1:8787'])).toThrow(
      ExternalRendererError,
    )
    expect(() => validateRendererOrigin('http://127.0.0.1:8787/#frag', ['127.0.0.1:8787'])).toThrow(
      ExternalRendererError,
    )
    expect(() => validateRendererOrigin('http://127.0.0.1:8787', [])).toThrow(ExternalRendererError)
    expect(() => validateRendererOrigin('http://127.0.0.1:8787', ['*.127.0.0.1'])).toThrow(ExternalRendererError)
    expect(() => validateRendererOrigin('http://127.0.0.1:8787', ['127.0.0.1:9999'])).toThrow(ExternalRendererError)
    expect(() => validateRendererOrigin('http://sub.worker.ts.net:8787', ['worker.ts.net'])).toThrow(
      ExternalRendererError,
    )

    expect(parseAllowedRendererHost('127.0.0.1:8787')).toEqual({ hostname: '127.0.0.1', port: '8787' })
    expect(parseAllowedRendererHost('[::1]:8787')).toEqual({ hostname: '::1', port: '8787' })
    expect(validateRendererOrigin('http://127.0.0.1:8787/', ['127.0.0.1']).origin).toBe('http://127.0.0.1:8787')
    expect(validateRendererOrigin('http://[::1]:8787', ['[::1]:8787']).origin).toBe('http://[::1]:8787')
    expect(validateRendererOrigin('http://100.117.164.34:8787', ['100.117.164.34:8787']).origin).toBe(
      'http://100.117.164.34:8787',
    )
  })

  it('rejects link-local, metadata, unspecified, group-cast, and IPv4-mapped metadata addresses', () => {
    expect(isBlockedRendererIp('169.254.169.254')).toBe(true)
    expect(isBlockedRendererIp('::ffff:169.254.169.254')).toBe(true)
    expect(isBlockedRendererIp('::ffff:a9fe:a9fe')).toBe(true)
    expect(isBlockedRendererIp('fe80::1')).toBe(true)
    expect(isBlockedRendererIp('0.0.0.0')).toBe(true)
    expect(isBlockedRendererIp('::')).toBe(true)
    expect(isBlockedRendererIp('224.0.0.1')).toBe(true)
    expect(isBlockedRendererIp('ff02::1')).toBe(true)
    expect(isBlockedRendererIp('127.0.0.1')).toBe(false)
    expect(isBlockedRendererIp('::1')).toBe(false)
    expect(isBlockedRendererIp('100.117.164.34')).toBe(false)
  })

  it('pins DNS per request, rejects multi-answer metadata DNS, refuses redirects, enforces body cap and deadline', async () => {
    let seenRequests = 0
    const hostileServer = createServer((req, res) => {
      seenRequests += 1
      if (req.url === '/health' && req.headers['x-redirect'] === '1') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' })
        res.end()
        return
      }
      if (req.url === '/previews') {
        res.writeHead(302, { Location: 'http://127.0.0.1/' })
        res.end()
        return
      }
      if (req.url === '/tokens') {
        /* Stream more than EXTERNAL_RENDERER_MAX_RESPONSE_BYTES */
        res.writeHead(200, { 'Content-Type': 'application/json' })
        const chunk = Buffer.alloc(1024 * 1024, 97)
        let sent = 0
        const push = () => {
          while (sent <= EXTERNAL_RENDERER_MAX_RESPONSE_BYTES) {
            sent += chunk.byteLength
            if (!res.write(chunk)) {
              res.once('drain', push)
              return
            }
          }
          res.end()
        }
        push()
        return
      }
      if (req.url === '/render') {
        /* Stall body after headers */
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.write('{"partial":')
        return
      }
      sendJson(res, 200, {
        schemaVersion: RENDERER_SCHEMA_VERSION,
        status: 'ok',
        irPluginEnabled: true,
        nonRootUid: 1000,
      })
    })
    await new Promise<void>((resolve) => hostileServer.listen(0, '127.0.0.1', () => resolve()))
    const port = (hostileServer.address() as AddressInfo).port

    try {
      stubEnv('EXTERNAL_RENDERER_URL', `http://rebind.example.test:${port}`)
      stubEnv('EXTERNAL_RENDERER_ALLOWED_HOSTS', `rebind.example.test:${port}`)

      /* 1. Multi-answer DNS containing metadata IP is rejected before connecting */
      await expect(
        forwardExternalRendererRequest(
          { subpath: '/health', method: 'GET' },
          {
            lookup: async () => [
              { address: '127.0.0.1', family: 4 },
              { address: '169.254.169.254', family: 4 },
            ],
          },
        ),
      ).rejects.toMatchObject({ statusCode: 502 })
      expect(seenRequests).toBe(0)

      /* 2. DNS pinning: lookup returns 127.0.0.1; connection uses pinned IP */
      let lookupCount = 0
      const ok = await forwardExternalRendererRequest(
        { subpath: '/health', method: 'GET' },
        {
          lookup: async () => {
            lookupCount += 1
            return lookupCount === 1
              ? [{ address: '127.0.0.1', family: 4 }]
              : [{ address: '169.254.169.254', family: 4 }]
          },
        },
      )
      expect(ok.status).toBe(200)
      expect(lookupCount).toBe(1)
      expect(seenRequests).toBe(1)

      /* 3. Redirects fail closed */
      stubEnv('EXTERNAL_RENDERER_URL', `http://127.0.0.1:${port}`)
      stubEnv('EXTERNAL_RENDERER_ALLOWED_HOSTS', `127.0.0.1:${port}`)
      await expect(forwardExternalRendererRequest({ subpath: '/previews', method: 'GET' })).rejects.toMatchObject({
        statusCode: 502,
      })

      /* 4. Response exceeding 32 MiB fails closed */
      await expect(forwardExternalRendererRequest({ subpath: '/tokens', method: 'GET' })).rejects.toMatchObject({
        statusCode: 502,
      })

      /* 5. Stalled body hits total request+body deadline */
      await expect(
        forwardExternalRendererRequest(
          {
            subpath: '/render',
            method: 'POST',
            body: {
              schemaVersion: RENDERER_SCHEMA_VERSION,
              previewId: 'com.example.Preview',
              themeMode: 'light',
              changedFiles: [],
            },
          },
          { timeoutMs: 80 },
        ),
      ).rejects.toMatchObject({ statusCode: 504 })
    } finally {
      hostileServer.closeAllConnections?.()
      await new Promise<void>((resolve) => hostileServer.close(() => resolve()))
    }
  }, 20_000)
})

describe('GET/POST /api/external-renderer/* when unconfigured', () => {
  it('returns 404 with zero upstream fetches when EXTERNAL_RENDERER_URL is unset', async () => {
    const offServer = await startServer({
      EXTERNAL_RENDERER_URL: '',
      EXTERNAL_RENDERER_ALLOWED_HOSTS: '',
    })
    try {
      const offOwner = new Client(offServer)
      await offOwner.signUp('er-off@test.dev', 'OffOwner')
      const cId = ((await (await offOwner.post('/api/canvases', { name: 'Off' })).json()) as { id: string }).id
      const unauth = await fetch(`${offServer.base}/api/external-renderer/health`)
      expect(unauth.status).toBe(401)
      const getRes = await offOwner.req('/api/external-renderer/health', {
        headers: { 'X-Canvas-Id': cId },
      })
      expect(getRes.status).toBe(404)
      const postRes = await offOwner.req('/api/external-renderer/render', {
        method: 'POST',
        headers: { 'X-Canvas-Id': cId },
        body: JSON.stringify({
          schemaVersion: RENDERER_SCHEMA_VERSION,
          previewId: 'p1',
          themeMode: 'light',
          changedFiles: [],
        }),
      })
      expect(postRes.status).toBe(404)
    } finally {
      offServer.stop()
      await offServer.stopped
    }
  }, 70_000)
})

describe('GET/POST /api/external-renderer/* authorization, stripping, and fail-closed proxy', () => {
  let server: Server
  let owner: Client
  let editorUser: Client
  let viewerUser: Client
  let commenterUser: Client
  let strangerUser: Client
  let workerCalls: RecordedWorkerCall[] = []
  let closeWorker: () => Promise<void>
  let workerPort = 0
  let canvasId = ''
  let privateCanvasId = ''
  let nextOverrideStatus = 200

  beforeAll(async () => {
    const srv = createServer((req, res) => {
      void (async () => {
        const body = await readStreamText(req)
        workerCalls.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body,
        })
        if (req.method === 'GET' && req.url === '/health') {
          return sendJson(res, 200, {
            schemaVersion: RENDERER_SCHEMA_VERSION,
            status: 'ok',
            irPluginEnabled: true,
            nonRootUid: 1000,
            revision: 3,
            updatedAtEpochMs: 1700000003000,
            previewCount: 1,
            lastReloadOk: true,
            lastReloadError: null,
          })
        }
        if (req.method === 'GET' && req.url === '/previews') {
          return sendJson(res, 200, {
            schemaVersion: RENDERER_SCHEMA_VERSION,
            revision: 3,
            updatedAtEpochMs: 1700000003000,
            previews: [
              {
                previewId: 'com.example.TemplateHomePreview',
                displayName: 'Template Home',
                file: 'app/src/main/java/com/example/TemplatePreview.kt',
                composable: 'TemplateHomePreview',
                supportedThemes: ['light', 'dark'],
                isFallback: false,
              },
            ],
          })
        }
        if (req.method === 'GET' && req.url === '/tokens') {
          return sendJson(res, 200, {
            schemaVersion: RENDERER_SCHEMA_VERSION,
            tokens: { 'color.primary.light': '#2457A7' },
            schemes: { light: { primary: '#2457A7' }, dark: { primary: '#AAC7FF' } },
            spacingDp: { cardPadding: 16 },
            cornerRadiusDp: { card: 12 },
          })
        }
        if (req.method === 'POST' && req.url === '/render') {
          const parsed = JSON.parse(body || '{}') as Record<string, unknown>
          if ('canvasId' in parsed) {
            return sendJson(res, 422, { error: 'Unknown breaking fields: canvasId' })
          }
          return sendJson(res, 200, {
            schemaVersion: RENDERER_SCHEMA_VERSION,
            commitSha: '1111111111111111111111111111111111111111',
            dirtyTree: false,
            previewId: parsed.previewId ?? 'com.example.TemplateHomePreview',
            themeMode: parsed.themeMode ?? 'light',
            imageWidthPx: 600,
            imageHeightPx: 800,
            renderPngBase64: PNG_B64,
            sourceRefs: [
              {
                file: 'app/src/main/java/com/example/TemplatePreview.kt',
                line: 42,
                composable: 'Column',
                nodeId: 'TemplatePreview.kt:42:Column#0',
                boundsPx: { left: 0, top: 0, right: 600, bottom: 800 },
                imageWidthPx: 600,
                imageHeightPx: 800,
              },
            ],
            fileSha256ByPath: {
              'app/src/main/java/com/example/TemplatePreview.kt': SHA_A,
            },
            telemetry: {
              schemaVersion: RENDERER_SCHEMA_VERSION,
              syncMs: 10,
              psiScanMs: 5,
              compileMs: 50,
              layoutlibRenderMs: 20,
              totalReloadMs: 85,
              overrideFastPathMs: null,
              lintMs: 4,
              heapUsedMb: 100,
              moduleCount: 1,
              uiLocCount: 120,
              cacheHit: true,
              coalescedCount: 0,
              conflictCount: 0,
            },
          })
        }
        if (req.method === 'POST' && req.url === '/override') {
          const parsed = JSON.parse(body || '{}') as Record<string, unknown>
          if ('canvasId' in parsed) {
            return sendJson(res, 422, { error: 'Unknown breaking fields: canvasId' })
          }
          if (nextOverrideStatus === 409) {
            return sendJson(res, 409, {
              schemaVersion: RENDERER_SCHEMA_VERSION,
              status: 'REJECTED',
              renderPngBase64: null,
              overrideFastPathMs: null,
              patchOutcome: 'CONFLICT_SHA_MISMATCH',
              reason: 'Stale SHA',
              updatedSha256: null,
            })
          }
          return sendJson(res, 200, {
            schemaVersion: RENDERER_SCHEMA_VERSION,
            status: 'APPLIED',
            renderPngBase64: PNG_B64,
            overrideFastPathMs: 45,
            patchOutcome: 'OWNED',
            reason: null,
            updatedSha256: SHA_B,
          })
        }
        sendJson(res, 404, { error: 'not found' })
      })()
    })
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    workerPort = (srv.address() as AddressInfo).port
    closeWorker = () => new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())))

    server = await startServer({
      EXTERNAL_RENDERER_URL: `http://127.0.0.1:${workerPort}`,
      EXTERNAL_RENDERER_ALLOWED_HOSTS: `127.0.0.1:${workerPort}`,
    })
    owner = new Client(server)
    editorUser = new Client(server)
    viewerUser = new Client(server)
    commenterUser = new Client(server)
    strangerUser = new Client(server)
    await owner.signUp('er-owner@test.dev', 'Owner')
    await editorUser.signUp('er-editor@test.dev', 'Editor')
    await viewerUser.signUp('er-viewer@test.dev', 'Viewer')
    await commenterUser.signUp('er-commenter@test.dev', 'Commenter')
    await strangerUser.signUp('er-stranger@test.dev', 'Stranger')

    const cRes = await owner.post('/api/canvases', { name: 'Renderer Canvas' })
    canvasId = ((await cRes.json()) as { id: string }).id
    const pRes = await owner.post('/api/canvases', { name: 'Private Canvas' })
    privateCanvasId = ((await pRes.json()) as { id: string }).id
  }, 70_000)

  afterAll(async () => {
    server?.stop()
    if (server) await server.stopped
    await closeWorker?.()
  })

  it('enforces auth, canvas lookup, view/comment 403 before upstream, editor revocation, header/body stripping, and 409/413', async () => {
    workerCalls = []
    const renderBody = {
      schemaVersion: RENDERER_SCHEMA_VERSION,
      previewId: 'com.example.TemplateHomePreview',
      themeMode: 'light',
      changedFiles: [],
      canvasId,
    }
    const overrideBody = {
      schemaVersion: RENDERER_SCHEMA_VERSION,
      nodeId: 'TemplatePreview.kt:42:Column#0',
      file: 'app/src/main/java/com/example/TemplatePreview.kt',
      property: 'padding',
      value: '24.dp',
      expectedSha256: SHA_A,
      canvasId,
    }

    /* 1. Unauthenticated -> 401, zero upstream calls */
    const anonRes = await fetch(`${server.base}/api/external-renderer/health`, { headers: { 'X-Canvas-Id': canvasId } })
    expect(anonRes.status).toBe(401)
    expect(workerCalls).toHaveLength(0)

    /* 2. Missing/malformed X-Canvas-Id -> 400, nonexistent canvas -> 404, stranger on private -> 403 */
    expect((await owner.get('/api/external-renderer/health')).status).toBe(400)
    expect(
      (await owner.req('/api/external-renderer/health', { headers: { 'X-Canvas-Id': 'nonexistent-canvas' } })).status,
    ).toBe(404)
    expect(
      (await strangerUser.req('/api/external-renderer/health', { headers: { 'X-Canvas-Id': privateCanvasId } })).status,
    ).toBe(403)
    expect(workerCalls).toHaveLength(0)

    /* 3. View-link user: GET succeeds, POST render/override fail with 403 and ZERO upstream calls */
    expect((await owner.patch(`/api/canvases/${canvasId}`, { linkAccess: 'view' })).status).toBe(200)
    expect(
      (await viewerUser.req('/api/external-renderer/health', { headers: { 'X-Canvas-Id': canvasId } })).status,
    ).toBe(200)
    expect(
      (await viewerUser.req('/api/external-renderer/previews', { headers: { 'X-Canvas-Id': canvasId } })).status,
    ).toBe(200)
    expect(
      (await viewerUser.req('/api/external-renderer/tokens', { headers: { 'X-Canvas-Id': canvasId } })).status,
    ).toBe(200)
    const callsAfterViewGet = workerCalls.length
    expect(callsAfterViewGet).toBe(3)

    const viewRender = await viewerUser.req('/api/external-renderer/render', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId },
      body: JSON.stringify(renderBody),
    })
    const viewOverride = await viewerUser.req('/api/external-renderer/override', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId },
      body: JSON.stringify(overrideBody),
    })
    expect(viewRender.status).toBe(403)
    expect(viewOverride.status).toBe(403)
    expect(workerCalls).toHaveLength(callsAfterViewGet)

    /* 4. Comment-link user: GET succeeds, POST render/override fail with 403 and ZERO upstream calls */
    expect((await owner.patch(`/api/canvases/${canvasId}`, { linkAccess: 'comment' })).status).toBe(200)
    expect(
      (await commenterUser.req('/api/external-renderer/health', { headers: { 'X-Canvas-Id': canvasId } })).status,
    ).toBe(200)
    const callsAfterCommentGet = workerCalls.length
    const commentRender = await commenterUser.req('/api/external-renderer/render', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId },
      body: JSON.stringify(renderBody),
    })
    const commentOverride = await commenterUser.req('/api/external-renderer/override', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId },
      body: JSON.stringify(overrideBody),
    })
    expect(commentRender.status).toBe(403)
    expect(commentOverride.status).toBe(403)
    expect(workerCalls).toHaveLength(callsAfterCommentGet)

    /* 5. Editor link succeeds on POST render + override, stripping cookies/auth/scope */
    expect((await owner.patch(`/api/canvases/${canvasId}`, { linkAccess: 'edit' })).status).toBe(200)
    const edRender = await editorUser.req('/api/external-renderer/render', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId, Authorization: 'Bearer secret-token' },
      body: JSON.stringify(renderBody),
    })
    expect(edRender.status).toBe(200)
    const edOverride = await editorUser.req('/api/external-renderer/override', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId, Authorization: 'Bearer secret-token' },
      body: JSON.stringify(overrideBody),
    })
    expect(edOverride.status).toBe(200)
    const lastTwo = workerCalls.slice(-2)
    for (const call of lastTwo) {
      expect(call.headers['x-canvas-id']).toBeUndefined()
      expect(call.headers.cookie).toBeUndefined()
      expect(call.headers.authorization).toBeUndefined()
      expect(JSON.parse(call.body)).not.toHaveProperty('canvasId')
    }

    /* 6. Revocation takes effect immediately on the next POST */
    expect((await owner.patch(`/api/canvases/${canvasId}`, { linkAccess: 'view' })).status).toBe(200)
    const countBeforeRevoke = workerCalls.length
    const revokedPost = await editorUser.req('/api/external-renderer/override', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId },
      body: JSON.stringify(overrideBody),
    })
    expect(revokedPost.status).toBe(403)
    expect(workerCalls).toHaveLength(countBeforeRevoke)

    /* 7. Structured 409 from worker passes through; >1 MiB POST body fails 413 */
    nextOverrideStatus = 409
    const conflictRes = await owner.req('/api/external-renderer/override', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId },
      body: JSON.stringify(overrideBody),
    })
    expect(conflictRes.status).toBe(409)
    expect(((await conflictRes.json()) as { patchOutcome: string }).patchOutcome).toBe('CONFLICT_SHA_MISMATCH')
    nextOverrideStatus = 200

    const tooBig = await owner.req('/api/external-renderer/render', {
      method: 'POST',
      headers: { 'X-Canvas-Id': canvasId },
      body: JSON.stringify({
        ...renderBody,
        changedFiles: ['x'.repeat(EXTERNAL_RENDERER_MAX_REQUEST_BYTES + 1024)],
      }),
    })
    expect(tooBig.status).toBe(413)
    expect(await freePort()).toBeGreaterThan(0)
  }, 30_000)
})
