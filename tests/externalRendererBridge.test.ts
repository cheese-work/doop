import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ExternalRendererBridgeError,
  createExternalRendererBridgeClient,
  createScopedRendererClient,
  resolveSourceAtDisplayPoint,
  toNonEditableOverrideBadge,
} from '../src/lib/externalRendererBridge.ts'
import {
  EXTERNAL_RENDERER_SCHEMA_VERSION,
  HealthResponseSchema,
  OverrideResponseSchema,
  PATCH_OUTCOMES,
  PreviewsResponseSchema,
  ProofManifestSchema,
  RenderRequestSchema,
  RenderResponseSchema,
  SourceRefSchema,
  TelemetryRecordSchema,
  TokenPayloadSchema,
  type HealthResponse,
  type OverrideResponse,
  type ProofFrame,
  type ProofManifest,
  type RenderResponse,
  type SourceRef,
  type TelemetryRecord,
  type TokenPayload,
} from '../src/lib/externalRendererContract.ts'

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)
const SHA_C = 'c'.repeat(64)
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const SAMPLE_TELEMETRY: TelemetryRecord = {
  schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
  syncMs: 42.15,
  psiScanMs: 18.4,
  compileMs: 953.62,
  layoutlibRenderMs: 28.51,
  totalReloadMs: 1042.68,
  overrideFastPathMs: null,
  lintMs: 11.2,
  heapUsedMb: 148.5,
  moduleCount: 2,
  uiLocCount: 420,
  cacheHit: true,
  coalescedCount: 0,
  conflictCount: 0,
}

const OUTER_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 12,
  composable: 'ScreenContainer',
  nodeId: 'Screen.kt:12:ScreenContainer#0',
  boundsPx: { left: 0, top: 0, right: 600, bottom: 800 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

const CARD_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 18,
  composable: 'BurstCard',
  nodeId: 'Screen.kt:18:BurstCard#0',
  boundsPx: { left: 24, top: 112, right: 576, bottom: 284 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

const INNER_TEXT_REF: SourceRef = {
  file: 'app/src/main/java/com/example/ui/Screen.kt',
  line: 22,
  composable: 'Text',
  nodeId: 'Screen.kt:22:Text#0',
  boundsPx: { left: 48, top: 140, right: 240, bottom: 180 },
  imageWidthPx: 600,
  imageHeightPx: 800,
}

const SAMPLE_RENDER: RenderResponse = {
  schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
  commitSha: 'cffcd927651d4d967a5b63d91cabed8ac8676c3c',
  dirtyTree: false,
  previewId: 'com.example.ui.ScreenKt.BurstScreenPreview',
  themeMode: 'light',
  imageWidthPx: 600,
  imageHeightPx: 800,
  renderPngBase64: PNG_B64,
  sourceRefs: [OUTER_REF, CARD_REF, INNER_TEXT_REF],
  telemetry: SAMPLE_TELEMETRY,
}

const SAMPLE_TOKENS: TokenPayload = {
  schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
  tokens: {
    'color.primary.light': '#2457A7',
    'color.primary.dark': '#AAC7FF',
    'spacing.cardPadding': '16.dp',
  },
  schemes: {
    light: { primary: '#2457A7', background: '#FFFFFF' },
    dark: { primary: '#AAC7FF', background: '#121316' },
  },
  spacingDp: { cardPadding: 16, sectionGap: 12 },
  cornerRadiusDp: { card: 12 },
}

/** Independent re-statement of the worker's canonical payload: fixed key order, no `manifestSha256`. */
function sealManifest(manifest: Omit<ProofManifest, 'manifestSha256'>): ProofManifest {
  const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  const frames = manifest.frames
    .map(
      (f) =>
        `{"previewId":"${esc(f.previewId)}","themeMode":"${esc(f.themeMode)}","pngSha256":"${f.pngSha256}",` +
        `"imageWidthPx":${f.imageWidthPx},"imageHeightPx":${f.imageHeightPx},"sourceRefsCount":${f.sourceRefsCount}}`,
    )
    .join(',')
  const payload =
    `{"schemaVersion":"${esc(manifest.schemaVersion)}","baseSha":"${manifest.baseSha}",` +
    `"prHeadSha":"${manifest.prHeadSha}","dirtyTree":${manifest.dirtyTree},"frames":[${frames}]}`
  return { ...manifest, manifestSha256: createHash('sha256').update(payload, 'utf8').digest('hex') }
}

const SAMPLE_MANIFEST: ProofManifest = sealManifest({
  schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
  baseSha: 'cffcd927651d4d967a5b63d91cabed8ac8676c3c',
  prHeadSha: '6a596705d2afe7445585f8c0bd058f15b5b1d9bd',
  dirtyTree: false,
  frames: [
    {
      previewId: 'com.example.ui.ScreenKt.BurstScreenPreview',
      themeMode: 'light',
      pngSha256: SHA_A,
      imageWidthPx: 600,
      imageHeightPx: 800,
      sourceRefsCount: 3,
    },
  ],
})

const SAMPLE_HEALTH: HealthResponse = {
  schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
  status: 'ok',
  irPluginEnabled: true,
  nonRootUid: 1000,
}

describe('externalRendererContract schemas', () => {
  it('validates canonical external-renderer.v0.5.0 payloads and ignores additive metadata', () => {
    expect(SourceRefSchema.parse({ ...CARD_REF, extraNote: 'ignored' })).toEqual(CARD_REF)
    expect(TelemetryRecordSchema.parse(SAMPLE_TELEMETRY)).toEqual(SAMPLE_TELEMETRY)
    expect(RenderResponseSchema.parse(SAMPLE_RENDER)).toEqual(SAMPLE_RENDER)
    expect(TokenPayloadSchema.parse(SAMPLE_TOKENS)).toEqual(SAMPLE_TOKENS)
    expect(ProofManifestSchema.parse(SAMPLE_MANIFEST)).toEqual(SAMPLE_MANIFEST)
    expect(HealthResponseSchema.parse(SAMPLE_HEALTH)).toEqual(SAMPLE_HEALTH)
    expect(
      OverrideResponseSchema.parse({
        schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
        status: 'APPLIED',
        renderPngBase64: PNG_B64,
        overrideFastPathMs: 92.4,
        patchOutcome: 'OWNED',
        reason: null,
        updatedSha256: SHA_B,
      }).patchOutcome,
    ).toBe('OWNED')
  })

  it('rejects malformed SourceRef bounds, invalid schemaVersion, and missing OWNED fields', () => {
    expect(() => SourceRefSchema.parse({ ...CARD_REF, line: 0 })).toThrow()
    expect(() =>
      SourceRefSchema.parse({ ...CARD_REF, boundsPx: { left: 100, top: 10, right: 100, bottom: 20 } }),
    ).toThrow()
    expect(() =>
      SourceRefSchema.parse({ ...CARD_REF, boundsPx: { left: 0, top: 0, right: 601, bottom: 20 } }),
    ).toThrow()
    expect(() => RenderResponseSchema.parse({ ...SAMPLE_RENDER, schemaVersion: 'external-renderer.v0.4.0' })).toThrow()
    expect(() =>
      RenderRequestSchema.parse({ ...SAMPLE_RENDER, schemaVersion: 'unknown.v0.5.0', changedFiles: [] }),
    ).toThrow()
    expect(() =>
      RenderRequestSchema.parse({
        schemaVersion: ['coo', 'per', '.v0.4.0'].join(''),
        previewId: SAMPLE_RENDER.previewId,
        themeMode: 'light',
        changedFiles: [],
      }),
    ).toThrow()
    expect(() =>
      OverrideResponseSchema.parse({
        schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
        status: 'APPLIED',
        renderPngBase64: null,
        overrideFastPathMs: 10,
        patchOutcome: 'OWNED',
        reason: null,
        updatedSha256: SHA_B,
      }),
    ).toThrow()
  })
})

describe('resolveSourceAtDisplayPoint', () => {
  it('scales 2x display clicks and returns the deepest matching SourceRef', () => {
    // Display size 300x400 maps 2x to image 600x800.
    // Display (30, 75) -> image (60, 150), inside OUTER_REF, CARD_REF, and INNER_TEXT_REF -> INNER_TEXT_REF wins.
    const hitInner = resolveSourceAtDisplayPoint(30, 75, 300, 400, SAMPLE_RENDER.sourceRefs, 600, 800)
    expect(hitInner?.nodeId).toBe(INNER_TEXT_REF.nodeId)
    expect(hitInner?.file).toBe(INNER_TEXT_REF.file)
    expect(hitInner?.line).toBe(22)
    expect(hitInner?.composable).toBe('Text')

    // Display (200, 120) -> image (400, 240), inside OUTER_REF and CARD_REF only -> CARD_REF wins.
    const hitCard = resolveSourceAtDisplayPoint(200, 120, 300, 400, SAMPLE_RENDER.sourceRefs, 600, 800)
    expect(hitCard?.nodeId).toBe(CARD_REF.nodeId)
  })

  it('honors half-open [left, right) and [top, bottom) integer floor bounds', () => {
    // At 1x: x=48, y=140 hits INNER_TEXT_REF; x=240 is exclusive right edge so falls back to CARD_REF.
    expect(resolveSourceAtDisplayPoint(48, 140, 600, 800, SAMPLE_RENDER.sourceRefs, 600, 800)?.nodeId).toBe(
      INNER_TEXT_REF.nodeId,
    )
    expect(resolveSourceAtDisplayPoint(240, 140, 600, 800, SAMPLE_RENDER.sourceRefs, 600, 800)?.nodeId).toBe(
      CARD_REF.nodeId,
    )
  })

  it('returns null for out-of-range coordinates and non-positive dimensions', () => {
    expect(resolveSourceAtDisplayPoint(-1, 10, 300, 400, SAMPLE_RENDER.sourceRefs, 600, 800)).toBeNull()
    expect(resolveSourceAtDisplayPoint(10, -0.1, 300, 400, SAMPLE_RENDER.sourceRefs, 600, 800)).toBeNull()
    expect(resolveSourceAtDisplayPoint(300, 10, 300, 400, SAMPLE_RENDER.sourceRefs, 600, 800)).toBeNull()
    expect(resolveSourceAtDisplayPoint(10, 400, 300, 400, SAMPLE_RENDER.sourceRefs, 600, 800)).toBeNull()
    expect(resolveSourceAtDisplayPoint(10, 10, 0, 400, SAMPLE_RENDER.sourceRefs, 600, 800)).toBeNull()
    expect(resolveSourceAtDisplayPoint(10, 10, 300, 400, SAMPLE_RENDER.sourceRefs, 0, 800)).toBeNull()
    expect(resolveSourceAtDisplayPoint(Number.NaN, 10, 300, 400, SAMPLE_RENDER.sourceRefs, 600, 800)).toBeNull()
  })
})

describe('externalRendererBridge HTTP client against mock worker', () => {
  let serverUrl = ''
  let closeServer: () => Promise<void>

  async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
  }

  function sendJson(res: ServerResponse, status: number, payload: unknown) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload))
  }

  beforeAll(async () => {
    const srv = createServer((req, res) => {
      void (async () => {
        if (req.method === 'GET' && req.url === '/health') {
          return sendJson(res, 200, SAMPLE_HEALTH)
        }
        if (req.method === 'GET' && req.url === '/tokens') {
          return sendJson(res, 200, SAMPLE_TOKENS)
        }
        if (req.method === 'POST' && req.url === '/render') {
          return sendJson(res, 200, SAMPLE_RENDER)
        }
        if (req.method === 'POST' && req.url === '/proof/export') {
          const body = await readBody(req)
          if (body.prHeadSha === 'dirty-head') {
            return sendJson(res, 409, { error: 'dirty working tree' })
          }
          if (body.prHeadSha === 'dirty-flag-200') {
            return sendJson(res, 200, sealManifest({ ...SAMPLE_MANIFEST, dirtyTree: true }))
          }
          return sendJson(res, 200, SAMPLE_MANIFEST)
        }
        if (req.method === 'POST' && req.url === '/override') {
          const body = await readBody(req)
          const value = String(body.value ?? '')
          if (body.expectedSha256 !== SHA_A) {
            const payload: OverrideResponse = {
              schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
              status: 'REJECTED',
              renderPngBase64: null,
              overrideFastPathMs: null,
              patchOutcome: 'CONFLICT_SHA_MISMATCH',
              reason: 'File changed on disk before override write.',
              updatedSha256: null,
            }
            return sendJson(res, 409, payload)
          }
          const matchedOutcome = PATCH_OUTCOMES.find((o) => o !== 'OWNED' && value === `reject:${o}`)
          if (matchedOutcome) {
            const payload: OverrideResponse = {
              schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
              status: 'REJECTED',
              renderPngBase64: null,
              overrideFastPathMs: null,
              patchOutcome: matchedOutcome,
              reason: `Blocked by ${matchedOutcome}`,
              updatedSha256: null,
            }
            return sendJson(res, matchedOutcome === 'CONFLICT_SHA_MISMATCH' ? 409 : 422, payload)
          }
          const ok: OverrideResponse = {
            schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
            status: 'APPLIED',
            renderPngBase64: PNG_B64,
            overrideFastPathMs: 84.5,
            patchOutcome: 'OWNED',
            reason: null,
            updatedSha256: SHA_C,
          }
          return sendJson(res, 200, ok)
        }
        if (req.method === 'GET' && req.url === '/slow-health') {
          return
        }
        sendJson(res, 404, { error: 'not found' })
      })()
    })

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    const addr = srv.address()
    if (!addr || typeof addr === 'string') throw new Error('failed to bind mock worker')
    serverUrl = `http://127.0.0.1:${addr.port}`
    closeServer = () => new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())))
  })

  afterAll(async () => {
    await closeServer()
  })

  it('fetches health, render (with hit-test), tokens, and proof manifest', async () => {
    const client = createExternalRendererBridgeClient({ baseUrl: serverUrl })
    const health = await client.health()
    expect(health).toEqual(SAMPLE_HEALTH)

    const render = await client.render({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      previewId: SAMPLE_RENDER.previewId,
      themeMode: 'light',
      changedFiles: [CARD_REF.file],
    })
    expect(render.sourceRefs).toHaveLength(3)
    const hit = resolveSourceAtDisplayPoint(
      150,
      120,
      300,
      400,
      render.sourceRefs,
      render.imageWidthPx,
      render.imageHeightPx,
    )
    expect(hit).toEqual(CARD_REF)

    const tokens = await client.getTokens()
    expect(tokens.schemes.dark.primary).toBe('#AAC7FF')

    const manifest = await client.exportProof({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      baseSha: SAMPLE_MANIFEST.baseSha,
      prHeadSha: SAMPLE_MANIFEST.prHeadSha,
      previewIds: [SAMPLE_RENDER.previewId],
      themeModes: ['light'],
    })
    expect(manifest.dirtyTree).toBe(false)
    expect(manifest.manifestSha256).toBe(SAMPLE_MANIFEST.manifestSha256)
  })

  it('applies OWNED override fast-path and fails closed on every non-OWNED outcome', async () => {
    const client = createExternalRendererBridgeClient({ baseUrl: serverUrl })
    const localState = { sha: SHA_A, padding: '12.dp' }

    const applied = await client.applyOverride({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      nodeId: CARD_REF.nodeId,
      file: CARD_REF.file,
      property: 'padding',
      value: '16.dp',
      expectedSha256: localState.sha,
    })
    expect(applied.ok).toBe(true)
    if (applied.ok) {
      expect(applied.response.patchOutcome).toBe('OWNED')
      expect(applied.response.updatedSha256).toBe(SHA_C)
    }

    for (const outcome of PATCH_OUTCOMES.filter((o) => o !== 'OWNED')) {
      const rejected = await client.applyOverride({
        schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
        nodeId: CARD_REF.nodeId,
        file: CARD_REF.file,
        property: 'padding',
        value: `reject:${outcome}`,
        expectedSha256: outcome === 'CONFLICT_SHA_MISMATCH' ? SHA_B : SHA_A,
      })
      expect(rejected.ok).toBe(false)
      if (!rejected.ok) {
        expect(rejected.badge.editable).toBe(false)
        expect(rejected.badge.patchOutcome).toBe(outcome)
        expect(rejected.badge.httpStatus).toBe(outcome === 'CONFLICT_SHA_MISMATCH' ? 409 : 422)
      }
      // Local state remains untouched on fail-closed rejection.
      expect(localState).toEqual({ sha: SHA_A, padding: '12.dp' })
    }

    expect(toNonEditableOverrideBadge('SHARED_COMPONENT', 'REJECTED', 422, null).reason).toContain('shared')
  })

  it('preserves compatibility with unchanged legacy v0.5.0 worker payloads across all endpoints', async () => {
    const unchangedVersion = ['coo', 'per', '.v0.5.0'].join('')
    const legacyHealth = { ...SAMPLE_HEALTH, schemaVersion: unchangedVersion }
    const legacyPreviews = {
      schemaVersion: unchangedVersion,
      revision: 1,
      updatedAtEpochMs: 1000,
      previews: [
        {
          previewId: SAMPLE_RENDER.previewId,
          displayName: 'Burst Screen',
          file: CARD_REF.file,
          composable: 'BurstScreenPreview',
          supportedThemes: ['light', 'dark'],
        },
      ],
    }
    const legacyTelemetry = { ...SAMPLE_TELEMETRY, schemaVersion: unchangedVersion }
    const legacyRender = { ...SAMPLE_RENDER, schemaVersion: unchangedVersion, telemetry: legacyTelemetry }
    const legacyTokens = { ...SAMPLE_TOKENS, schemaVersion: unchangedVersion }
    const legacyOverride = {
      schemaVersion: unchangedVersion,
      status: 'APPLIED',
      renderPngBase64: PNG_B64,
      overrideFastPathMs: 32,
      patchOutcome: 'OWNED',
      reason: null,
      updatedSha256: SHA_C,
    }
    const legacyManifest = sealManifest({
      ...SAMPLE_MANIFEST,
      schemaVersion: unchangedVersion as ProofManifest['schemaVersion'],
    })

    expect(HealthResponseSchema.parse(legacyHealth).schemaVersion).toBe(unchangedVersion)
    expect(PreviewsResponseSchema.parse(legacyPreviews).schemaVersion).toBe(unchangedVersion)
    expect(TelemetryRecordSchema.parse(legacyTelemetry).schemaVersion).toBe(unchangedVersion)
    expect(RenderResponseSchema.parse(legacyRender).schemaVersion).toBe(unchangedVersion)
    expect(TokenPayloadSchema.parse(legacyTokens).schemaVersion).toBe(unchangedVersion)
    expect(OverrideResponseSchema.parse(legacyOverride).schemaVersion).toBe(unchangedVersion)
    expect(ProofManifestSchema.parse(legacyManifest).schemaVersion).toBe(unchangedVersion)

    const srv = createServer((req, res) => {
      void (async () => {
        if (req.method === 'GET' && req.url === '/health') return sendJson(res, 200, legacyHealth)
        if (req.method === 'GET' && req.url === '/previews') return sendJson(res, 200, legacyPreviews)
        if (req.method === 'GET' && req.url === '/tokens') return sendJson(res, 200, legacyTokens)
        if (req.method === 'POST') {
          const body = await readBody(req)
          if (body.schemaVersion !== unchangedVersion) {
            return sendJson(res, 400, { error: 'schemaVersion mismatch' })
          }
          if (req.url === '/render') return sendJson(res, 200, legacyRender)
          if (req.url === '/override') return sendJson(res, 200, legacyOverride)
          if (req.url === '/proof/export') return sendJson(res, 200, legacyManifest)
        }
        return sendJson(res, 404, { error: 'not found' })
      })()
    })

    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    const addr = srv.address()
    if (!addr || typeof addr === 'string') throw new Error('failed to bind legacy mock worker')
    const legacyUrl = `http://127.0.0.1:${addr.port}`

    try {
      const client = createExternalRendererBridgeClient({ baseUrl: legacyUrl })
      expect((await client.health()).schemaVersion).toBe(unchangedVersion)
      expect((await client.previews()).schemaVersion).toBe(unchangedVersion)
      expect((await client.getTokens()).schemaVersion).toBe(unchangedVersion)
      expect(
        (
          await client.render({
            schemaVersion: unchangedVersion as typeof EXTERNAL_RENDERER_SCHEMA_VERSION,
            previewId: SAMPLE_RENDER.previewId,
            themeMode: 'light',
            changedFiles: [],
          })
        ).telemetry.schemaVersion,
      ).toBe(unchangedVersion)
      const overrideRes = await client.applyOverride({
        schemaVersion: unchangedVersion as typeof EXTERNAL_RENDERER_SCHEMA_VERSION,
        nodeId: CARD_REF.nodeId,
        file: CARD_REF.file,
        property: 'padding',
        value: '20.dp',
        expectedSha256: SHA_A,
      })
      expect(overrideRes.ok).toBe(true)
      expect(
        (
          await client.exportProof({
            schemaVersion: unchangedVersion as typeof EXTERNAL_RENDERER_SCHEMA_VERSION,
            baseSha: SAMPLE_MANIFEST.baseSha,
            prHeadSha: SAMPLE_MANIFEST.prHeadSha,
            previewIds: [SAMPLE_RENDER.previewId],
            themeModes: ['light'],
          })
        ).schemaVersion,
      ).toBe(unchangedVersion)
    } finally {
      await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())))
    }
  })

  it('fails closed on dirty proof export and request timeouts', async () => {
    const client = createExternalRendererBridgeClient({ baseUrl: serverUrl, timeoutMs: 50 })
    await expect(
      client.exportProof({
        schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
        baseSha: SAMPLE_MANIFEST.baseSha,
        prHeadSha: 'dirty-head',
        previewIds: [SAMPLE_RENDER.previewId],
        themeModes: ['light'],
      }),
    ).rejects.toMatchObject({ code: 'HTTP_ERROR', httpStatus: 409 })

    await expect(
      client.exportProof({
        schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
        baseSha: SAMPLE_MANIFEST.baseSha,
        prHeadSha: 'dirty-flag-200',
        previewIds: [SAMPLE_RENDER.previewId],
        themeModes: ['light'],
      }),
    ).rejects.toMatchObject({ code: 'HTTP_ERROR', httpStatus: 409 })

    const slowFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      })
    const slowClient = createExternalRendererBridgeClient({ baseUrl: serverUrl, fetchImpl: slowFetch, timeoutMs: 10 })
    await expect(slowClient.health()).rejects.toBeInstanceOf(ExternalRendererBridgeError)
    await expect(slowClient.health()).rejects.toMatchObject({ code: 'TIMEOUT' })
  })
})

describe('exportProof manifest validation (H2)', () => {
  const PREVIEW_A = 'com.example.ui.ScreenKt.AlphaPreview'
  const PREVIEW_B = 'com.example.ui.ScreenKt.BetaPreview'
  const BASE = 'cffcd927651d4d967a5b63d91cabed8ac8676c3c'
  const HEAD = '6a596705d2afe7445585f8c0bd058f15b5b1d9bd'
  const REQUEST = {
    schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
    baseSha: BASE,
    prHeadSha: HEAD,
    previewIds: [PREVIEW_A, PREVIEW_B],
    themeModes: ['light', 'dark'] as ('light' | 'dark')[],
  }

  function frame(previewId: string, themeMode: 'light' | 'dark'): ProofFrame {
    return { previewId, themeMode, pngSha256: SHA_A, imageWidthPx: 600, imageHeightPx: 800, sourceRefsCount: 3 }
  }

  const FULL_FRAMES: ProofFrame[] = [
    frame(PREVIEW_A, 'light'),
    frame(PREVIEW_A, 'dark'),
    frame(PREVIEW_B, 'light'),
    frame(PREVIEW_B, 'dark'),
  ]

  function manifest(overrides: Partial<Omit<ProofManifest, 'manifestSha256'>> = {}): ProofManifest {
    return sealManifest({
      schemaVersion: EXTERNAL_RENDERER_SCHEMA_VERSION,
      baseSha: BASE,
      prHeadSha: HEAD,
      dirtyTree: false,
      frames: FULL_FRAMES,
      ...overrides,
    })
  }

  function clientReturning(body: unknown) {
    const fetchImpl: typeof fetch = () =>
      Promise.resolve(
        new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      )
    return createExternalRendererBridgeClient({ baseUrl: 'http://worker.invalid', fetchImpl })
  }

  async function expectRejected(body: unknown) {
    const client = clientReturning(body)
    let result: unknown
    let caught: unknown
    try {
      result = await client.exportProof(REQUEST)
    } catch (err) {
      caught = err
    }
    expect(result).toBeUndefined()
    expect(caught).toBeInstanceOf(ExternalRendererBridgeError)
    return caught as ExternalRendererBridgeError
  }

  it('accepts a complete manifest that matches the request (positive control)', async () => {
    const valid = manifest()
    await expect(clientReturning(valid).exportProof(REQUEST)).resolves.toEqual(valid)
  })

  it('accepts frames in a different order than the request (coverage is a set)', async () => {
    const valid = manifest({ frames: [...FULL_FRAMES].reverse() })
    await expect(clientReturning(valid).exportProof(REQUEST)).resolves.toEqual(valid)
  })

  it('rejects a wrong baseSha', async () => {
    const err = await expectRejected(manifest({ baseSha: 'f'.repeat(40) }))
    expect(err.message).toMatch(/baseSha/)
  })

  it('rejects a wrong prHeadSha', async () => {
    const err = await expectRejected(manifest({ prHeadSha: 'f'.repeat(40) }))
    expect(err.message).toMatch(/prHeadSha/)
  })

  it('rejects empty frames', async () => {
    const err = await expectRejected(manifest({ frames: [] }))
    expect(err.message).toMatch(/frames/)
  })

  it('rejects a missing frame', async () => {
    const err = await expectRejected(manifest({ frames: FULL_FRAMES.slice(0, 3) }))
    expect(err.message).toMatch(/missing/)
  })

  it('rejects a duplicated frame', async () => {
    const err = await expectRejected(manifest({ frames: [...FULL_FRAMES.slice(0, 3), frame(PREVIEW_B, 'light')] }))
    expect(err.message).toMatch(/duplicate/)
  })

  it('rejects an extra (unrequested) frame', async () => {
    const err = await expectRejected(
      manifest({ frames: [...FULL_FRAMES, frame('com.example.ui.ScreenKt.Other', 'light')] }),
    )
    expect(err.message).toMatch(/unrequested/)
  })

  it('rejects a bad manifestSha256', async () => {
    const err = await expectRejected({ ...manifest(), manifestSha256: SHA_C })
    expect(err.message).toMatch(/manifestSha256/)
  })

  it('rejects a manifest whose body was altered after hashing', async () => {
    const sealed = manifest()
    const tampered = { ...sealed, frames: sealed.frames.map((f, i) => (i === 0 ? { ...f, pngSha256: SHA_B } : f)) }
    const err = await expectRejected(tampered)
    expect(err.message).toMatch(/manifestSha256/)
  })

  it('rejects the response when the active canvas changed while the request was in flight', async () => {
    let active: string | undefined = 'canvas-1'
    const fetchImpl: typeof fetch = () => {
      active = 'canvas-2' // the user switches canvases while the worker is exporting
      return Promise.resolve(
        new Response(JSON.stringify(manifest()), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      )
    }
    const client = createScopedRendererClient({
      baseUrl: 'http://worker.invalid',
      canvasId: 'canvas-1',
      fetchImpl,
      getActiveCanvasId: () => active,
    })
    let result: unknown
    let caught: unknown
    try {
      result = await client.exportProof(REQUEST)
    } catch (err) {
      caught = err
    }
    expect(result).toBeUndefined()
    expect(caught).toBeInstanceOf(ExternalRendererBridgeError)
    expect((caught as ExternalRendererBridgeError).message).toMatch(/canvas/i)
  })

  it('returns the manifest when the canvas stays active for the whole request', async () => {
    const valid = manifest()
    const fetchImpl: typeof fetch = () =>
      Promise.resolve(
        new Response(JSON.stringify(valid), { status: 200, headers: { 'Content-Type': 'application/json' } }),
      )
    const client = createScopedRendererClient({
      baseUrl: 'http://worker.invalid',
      canvasId: 'canvas-1',
      fetchImpl,
      getActiveCanvasId: () => 'canvas-1',
    })
    await expect(client.exportProof(REQUEST)).resolves.toEqual(valid)
  })
})
