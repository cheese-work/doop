import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { forwardExternalRendererRequest } from '../server/externalRenderer.ts'
import { RENDERER_SCHEMA_VERSION, RendererBridgeError, createScopedRendererClient } from '../src/lib/api.ts'
import { stubEnv, unstubAllEnvs } from './envStub.ts'

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const telemetry = {
  schemaVersion: RENDERER_SCHEMA_VERSION,
  traceId: 'trace-1',
  syncMs: 1,
  psiScanMs: 2,
  compileMs: 3,
  layoutlibRenderMs: 4,
  totalReloadMs: 10,
  overrideFastPathMs: null,
  lintMs: 1,
  heapUsedMb: 64,
  moduleCount: 1,
  uiLocCount: 10,
  cacheHit: false,
  coalescedCount: 0,
  conflictCount: 0,
}

const failure = {
  schemaVersion: RENDERER_SCHEMA_VERSION,
  error: 'compile failed',
  errorCode: 'COMPILE_ERROR',
  traceId: 'trace-1',
  diagnostics: [{ file: 'app/Home.kt', line: 12, column: 5, severity: 'error', message: 'Unresolved reference: foo' }],
  errorSummary: {
    category: 'compile',
    message: 'compile failed',
    rootCause: 'Unresolved reference',
    stackTraceExcerpt: null,
  },
  telemetry,
}

const success = {
  schemaVersion: RENDERER_SCHEMA_VERSION,
  commitSha: 'c'.repeat(40),
  dirtyTree: false,
  previewId: 'home',
  themeMode: 'light',
  imageWidthPx: 1,
  imageHeightPx: 1,
  renderPngBase64: PNG_B64,
  sourceRefs: [
    {
      file: 'app/Home.kt',
      line: 3,
      composable: 'Card',
      nodeId: 'Home.kt:3:Card#0',
      parentNodeId: null,
      boundsPx: { left: 0, top: 0, right: 1, bottom: 1 },
      imageWidthPx: 1,
      imageHeightPx: 1,
    },
  ],
  traceId: 'trace-2',
  diagnostics: [{ file: 'app/Home.kt', line: 3, column: 1, severity: 'warning', message: 'unused' }],
  telemetry: { ...telemetry, traceId: 'trace-2' },
}

describe('render diagnostics pass through the proxy', () => {
  let close: () => Promise<void>
  let origin = ''

  beforeAll(async () => {
    const worker = createServer((_req, res) => {
      res.writeHead(422, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(failure))
    })
    await new Promise<void>((resolve) => worker.listen(0, '127.0.0.1', () => resolve()))
    origin = `http://127.0.0.1:${(worker.address() as AddressInfo).port}`
    close = () => new Promise<void>((resolve, reject) => worker.close((e) => (e ? reject(e) : resolve())))
  })

  afterAll(async () => close?.())
  afterEach(unstubAllEnvs)

  const point = () => {
    stubEnv('EXTERNAL_RENDERER_URL', origin)
    stubEnv('EXTERNAL_RENDERER_ALLOWED_HOSTS', origin.replace('http://', ''))
  }

  it('keeps the failed render status and body (traceId, diagnostics, errorSummary) untouched', async () => {
    point()
    const out = await forwardExternalRendererRequest({ subpath: '/render', method: 'POST', body: {} })
    expect(out.status).toBe(422)
    expect(out.data).toEqual(failure)
  })

  it('surfaces the failed body on the client error without a stack-trace-only message', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify(failure), { status: 422, headers: { 'Content-Type': 'application/json' } })
    const client = createScopedRendererClient({ canvasId: 'c1', fetchImpl })
    const err = await client
      .render({ schemaVersion: RENDERER_SCHEMA_VERSION, previewId: 'home', themeMode: 'light', changedFiles: [] })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RendererBridgeError)
    const bridge = err as InstanceType<typeof RendererBridgeError>
    expect(bridge.httpStatus).toBe(422)
    expect(bridge.renderError?.traceId).toBe('trace-1')
    expect(bridge.renderError?.diagnostics[0]).toMatchObject({ file: 'app/Home.kt', line: 12, severity: 'error' })
    expect(bridge.renderError?.errorSummary.rootCause).toBe('Unresolved reference')
  })

  it('parses traceId and diagnostics on a successful render and keeps parentNodeId', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify(success), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const client = createScopedRendererClient({ canvasId: 'c1', fetchImpl })
    const rendered = await client.render({
      schemaVersion: RENDERER_SCHEMA_VERSION,
      previewId: 'home',
      themeMode: 'light',
      changedFiles: [],
    })
    expect(rendered.traceId).toBe('trace-2')
    expect(rendered.diagnostics?.[0]?.severity).toBe('warning')
    expect(rendered.sourceRefs[0]?.parentNodeId).toBeNull()
  })

  it('still accepts an older worker that sends none of the new fields', async () => {
    const { traceId: _t, diagnostics: _d, ...legacy } = success
    const { traceId: _tt, ...legacyTelemetry } = success.telemetry
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ ...legacy, telemetry: legacyTelemetry }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    const client = createScopedRendererClient({ canvasId: 'c1', fetchImpl })
    const rendered = await client.render({
      schemaVersion: RENDERER_SCHEMA_VERSION,
      previewId: 'home',
      themeMode: 'light',
      changedFiles: [],
    })
    expect(rendered.traceId).toBeUndefined()
    expect(rendered.diagnostics).toBeUndefined()
  })
})
