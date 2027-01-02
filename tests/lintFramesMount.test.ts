import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { reloadEnv } from '../server/env.ts'
import { handleMcpRequest } from '../server/mcp.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { store } from '../server/store.ts'
import { runLintFrames } from '../server/lintFramesTool.ts'
import {
  assembleLintResult,
  resolveWindow,
  walkOrder,
  type LintResult,
  type LintRowInput,
  type PageScanInput,
} from '../shared/frameLintResult.ts'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import type { Frame } from '../shared/types.ts'

vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))
vi.mock('../server/db/persist.ts', () => ({
  readTasks: async () => ({ tasks: [], feedback: [] }),
  appendPageAuthor: () => {},
  inheritedAuthors: () => [],
  saveCanvas: () => {},
  saveFrame: () => {},
  saveActivity: () => {},
}))
vi.mock('../server/mcpOAuth.ts', () => ({
  MCP_SCOPES: [],
  mcpGrant: async () => ({ id: 'grant', userId: 'rc64-owner', clientId: null }),
}))
vi.mock('../server/mcpConnections.ts', () => ({ touchMcpToken: () => {} }))
vi.mock('../server/auth.ts', () => ({
  auth: {},
  getUserName: async () => 'RC-64 Owner',
  isBanned: async () => false,
}))
vi.mock('../server/analytics.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/analytics.ts')>()
  return { ...actual, capture: () => {} }
})

const OFFSET_CLIPPED_HTML = `<!doctype html><html><head><style>
  html,body{margin:0;padding:0;width:100%;height:810px;font-family:'DejaVu Sans',sans-serif;font-size:14px;background:#141414;color:#fff}
  *{box-sizing:border-box}
  .stage{position:relative;width:100%;height:810px;overflow:hidden}
  .popup{position:absolute;left:16px;top:268px;width:343px;background:#1A1D1F;border-radius:20px;padding:16px}
  .days{display:flex;gap:2px}
  .day{flex:1;height:78px;border-radius:12px;background:#333;text-align:center;font-size:12px;padding-top:8px}
  .d7{border:1px solid #FFD16A}
</style></head><body>
  <div class="stage">
    <div class="popup" data-doop-id="DailyCheckin.popup">
      <div class="days" data-doop-id="DailyCheckin.days">
        <div class="day" data-doop-id="DailyCheckin.D1">D1</div>
        <div class="day" data-doop-id="DailyCheckin.D2">D2</div>
        <div class="day" data-doop-id="DailyCheckin.D3">D3</div>
        <div class="day" data-doop-id="DailyCheckin.D4">D4</div>
        <div class="day" data-doop-id="DailyCheckin.D5">D5</div>
        <div class="day" data-doop-id="DailyCheckin.D6">D6</div>
        <div class="day d7" data-doop-id="DailyCheckin.D7">D7</div>
      </div>
    </div>
  </div>
</body></html>`

const FLEXIBLE_CONTROL_HTML = `<!doctype html><html><head><style>
  html,body{margin:0;padding:0;width:100%;height:810px;font-family:'DejaVu Sans',sans-serif;font-size:14px;background:#141414;color:#fff}
  *{box-sizing:border-box}
  .stage{position:relative;width:100%;height:810px;display:flex;align-items:center;justify-content:center;padding:16px}
  .popup{width:100%;max-width:343px;background:#1A1D1F;border-radius:20px;padding:16px}
  .days{display:flex;gap:2px}
  .day{flex:1;min-width:0;height:78px;border-radius:12px;background:#333;text-align:center;font-size:12px;padding-top:8px}
  .d7{border:1px solid #FFD16A}
</style></head><body>
  <div class="stage">
    <div class="popup" data-doop-id="DailyCheckin.popup">
      <div class="days" data-doop-id="DailyCheckin.days">
        <div class="day" data-doop-id="DailyCheckin.D1">D1</div>
        <div class="day" data-doop-id="DailyCheckin.D2">D2</div>
        <div class="day" data-doop-id="DailyCheckin.D3">D3</div>
        <div class="day" data-doop-id="DailyCheckin.D4">D4</div>
        <div class="day" data-doop-id="DailyCheckin.D5">D5</div>
        <div class="day" data-doop-id="DailyCheckin.D6">D6</div>
        <div class="day d7" data-doop-id="DailyCheckin.D7">D7</div>
      </div>
    </div>
  </div>
</body></html>`

const mountDir = '/apps/demo/'
const MOUNTED_COMPOSE_HTML = mountMarkerHtml(`/api/mounts${mountDir}sample/?screen=Sample`)
const build = { buildId: 'b1', sha: 'abc', screens: ['Sample'] }
const key = { rule: 'inset-seam', screen: 'Sample', case: 'cut40' }
const published = {
  schema: 'mount-lint/v1',
  ruleset: 'ml-1',
  buildId: build.buildId,
  sha: build.sha,
  cases: { cut40: { width: 401, height: 800, insetTop: 40 } },
  manifest: [key],
  rows: [
    {
      ...key,
      outcome: 'evaluated',
      picture: 'f'.repeat(64),
      finding: { level: 'warn', rect: { x: 0, y: 40, w: 401, h: 1 }, share: 0.97 },
    },
  ],
}

let upstream: Server
let http: Server
let client: Client
const upstreamRequests: string[] = []

beforeAll(async () => {
  upstream = createServer((req, res) => {
    const path = req.url ?? ''
    upstreamRequests.push(path)
    if (path.endsWith('/meta.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(build))
    } else if (path === mountDir + 'sample/lint.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(published))
    } else if (path === mountDir + 'redirect/lint.json') {
      res.writeHead(302, { Location: mountDir + 'sample/lint.json' }).end()
    } else if (path === mountDir + 'oversized/lint.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write(' '.repeat(2_000_001))
      res.end('{}')
    } else {
      res.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('MOUNT_UPSTREAM_URL', `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`)
  reloadEnv()
  const app = express()
  app.use(express.json({ limit: '1mb' }))
  app.all('/mcp', handleMcpRequest)
  http = createServer(app)
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  client = new Client({ name: 'rc64-lint-mount-test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: 'Bearer test-token' } },
    }),
  )
})

afterAll(async () => {
  vi.unstubAllEnvs()
  reloadEnv()
  await client?.close()
  await new Promise((resolve) => http?.close(resolve))
  await new Promise((resolve) => upstream?.close(resolve))
})

function seedCanvas(
  id: string,
  frames: Array<Partial<Frame> & Pick<Frame, 'id' | 'name' | 'html'>>,
  ownerId = 'rc64-owner',
): void {
  store.canvases.set(id, {
    id,
    name: 'RC-64',
    ownerId,
    createdAt: 0,
    updatedAt: 0,
    pages: [{ id: 'p1', name: 'Main' }],
    frames: frames.map((f, i) => ({
      canvasId: id,
      pageId: 'p1',
      x: i * 500,
      y: 0,
      width: 375,
      height: 810,
      createdAt: i + 1,
      updatedAt: i + 1,
      updatedBy: 'rc64-owner',
      ...f,
    })),
  } as never)
}

describe('MCP tool discovery and mounted-frame honesty in lint_frames (RC-64)', () => {
  it('exposes lint_frames in MCP listTools with mounted-frame coverage guidance', async () => {
    const { tools } = await client.listTools()
    const lintTool = tools.find((t) => t.name === 'lint_frames')
    expect(lintTool).toBeDefined()
    expect(lintTool?.description).toContain('Mounted frames use published checks')
  })

  it('returns a published warning for a mounted screen through MCP', async () => {
    seedCanvas('mount-sample', [{ id: 'sample', name: 'Sample', html: MOUNTED_COMPOSE_HTML }])
    const reply = await client.callTool({
      name: 'lint_frames',
      arguments: { canvas_id: 'mount-sample', agent_name: 'Demo' },
    })
    expect(reply.isError).toBeFalsy()
    const content = reply.content as Array<{ type: string; text?: string }>
    const body = JSON.parse(content.find((c) => c.type === 'text')!.text!) as LintResult
    expect(body.retry_frame_ids).toEqual([])
    expect(body.summary.by_rule).toEqual({ 'inset-seam': 1 })
    expect(body.frames[0]).toMatchObject({
      frame_id: 'sample',
      status: 'ok',
      page_rules: 'skipped',
      findings: [
        {
          rule: 'inset-seam',
          level: 'warn',
          viewport: { width: 401, height: 800 },
          message: 'inset-seam (cut40, inset 40 dp): 97% change across strip at (0, 40), 401 × 1 dp.',
        },
      ],
      page_findings: [],
    })
  })

  it('does not read upstream for a canvas the caller cannot view', async () => {
    seedCanvas('mount-private', [{ id: 'sample', name: 'Sample', html: MOUNTED_COMPOSE_HTML }], 'another-owner')
    upstreamRequests.length = 0
    const result = await client.callTool({
      name: 'lint_frames',
      arguments: { canvas_id: 'mount-private', agent_name: 'Demo' },
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).not.toContain('inset-seam')
    expect(upstreamRequests).toEqual([])
  })

  it.each([
    ['missing', 'HTTP status 404'],
    ['oversized', 'size limit'],
    ['redirect', 'HTTP status 302'],
  ])('reports the %s case as not checked', async (branch, reason) => {
    const canvasId = 'mount-' + branch
    const html = mountMarkerHtml(`/api/mounts${mountDir}${branch}/?screen=Sample`)
    seedCanvas(canvasId, [{ id: 'sample', name: 'Sample', html }])
    upstreamRequests.length = 0
    const reply = await client.callTool({
      name: 'lint_frames',
      arguments: { canvas_id: canvasId, agent_name: 'Demo' },
    })
    expect(reply.isError).toBeFalsy()
    const content = reply.content as Array<{ type: string; text?: string }>
    const body = JSON.parse(content.find((c) => c.type === 'text')!.text!) as LintResult
    expect(body.frames[0]).toMatchObject({
      status: 'NOT-RUN',
      page_rules: 'skipped',
      findings: [],
      reason: 'not checked: lint.json: ' + reason,
    })
    expect(body.retry_frame_ids).toEqual([])
    expect(upstreamRequests).toEqual([mountDir + branch + '/meta.json', mountDir + branch + '/lint.json'])
  })

  it.skipIf(!findBrowserPath())(
    'distinguishes offset warning (node + 320px), flexible clean HTML, and unchecked Compose mount in one real Chrome run',
    async () => {
      const canvasId = 'rc64-mixed-real'
      seedCanvas(canvasId, [
        { id: 'offset', name: 'Offset HTML', html: OFFSET_CLIPPED_HTML },
        { id: 'flexible', name: 'Flexible HTML', html: FLEXIBLE_CONTROL_HTML },
        { id: 'compose', name: 'Compose Mount', html: mountMarkerHtml('/api/mounts/apps/demo/missing/?screen=Sample') },
      ])
      const { result } = await runLintFrames({ canvas: store.canvases.get(canvasId)!, pageId: 'p1' })
      const byId = Object.fromEntries(result.frames.map((f) => [f.frame_id, f]))

      // 1. Deliberately offset HTML warns at 320 px naming the clipped node
      expect(byId.offset?.status).toBe('ok')
      expect(byId.offset?.page_rules).toBe('ok')
      const narrowFindings = byId.offset?.findings.filter((f) => f.viewport?.width === 320) ?? []
      expect(narrowFindings.length).toBeGreaterThanOrEqual(1)
      expect(narrowFindings.some((f) => f.element?.doop_id === 'DailyCheckin.D7')).toBe(true)
      expect(byId.offset?.findings.filter((f) => f.viewport?.width === 375)).toEqual([])

      // 2. Flexible HTML control is clean at both 375 px and 320 px
      expect(byId.flexible?.status).toBe('ok')
      expect(byId.flexible?.page_rules).toBe('ok')
      expect(byId.flexible?.findings).toEqual([])

      // 3. Missing mount results leave the frame unchecked
      expect(byId.compose?.status).toBe('NOT-RUN')
      expect(byId.compose?.page_rules).toBe('skipped')
      expect(byId.compose?.reason).toContain('not checked:')
      expect(byId.compose?.viewports).toEqual([])
      expect(result.page_complete).toBe(false)
      expect(result.retry_frame_ids).toEqual([])
      expect(result.summary.coverage).toEqual({
        render_ok: 2,
        render_not_run: 1,
        page_rules_ok: 2,
        page_rules_skipped: 1,
        page_rules_not_run: 0,
      })
    },
  )

  it('keeps mounted frames skipped and non-retryable when page scan fails, while transient HTML failures still retry', async () => {
    // 1. Direct assembler test: page scan NOT-RUN (e.g. page over 10M chars or deadline)
    // alongside an unsupported mount and two HTML frames (one render ok + page NOT-RUN, one render deadline).
    const keys = [
      { id: 'mount', createdAt: 1 },
      { id: 'html-page-failed', createdAt: 2 },
      { id: 'html-deadline', createdAt: 3 },
    ]
    const win = resolveWindow(walkOrder(keys), {})
    const rows: LintRowInput[] = [
      {
        frame_id: 'mount',
        frame_name: 'Mounted App',
        created_at: 1,
        updated_at: 1,
        status: 'NOT-RUN',
        reason: 'not checked: lint.json: HTTP status 404',
        viewports: [],
        findings: [],
        page_findings: [],
      },
      {
        frame_id: 'html-page-failed',
        frame_name: 'HTML OK render',
        created_at: 2,
        updated_at: 2,
        status: 'ok',
        viewports: [{ width: 375, height: 810, status: 'ok', ms: 10 }],
        findings: [],
        page_findings: [],
      },
      {
        frame_id: 'html-deadline',
        frame_name: 'HTML Timed Out',
        created_at: 3,
        updated_at: 3,
        status: 'NOT-RUN',
        reason: 'deadline',
        viewports: [],
        findings: [],
        page_findings: [],
      },
    ]
    const failedScan: PageScanInput = {
      scope: 'NOT-RUN',
      reason: 'page over 10000000 chars',
      frames_scanned: 0,
      chars_scanned: 0,
      ms: 2,
      skipped: [{ frame_id: 'mount', reason: 'unsupported: mounted frame' }],
      by_rule: {},
    }
    const assembled = assembleLintResult(win, rows, failedScan)
    const byId = Object.fromEntries(assembled.result.frames.map((f) => [f.frame_id, f]))

    expect(byId.mount?.status).toBe('NOT-RUN')
    expect(byId.mount?.page_rules).toBe('skipped')
    expect(byId['html-page-failed']?.page_rules).toBe('NOT-RUN')
    expect(byId['html-deadline']?.page_rules).toBe('NOT-RUN')
    expect(assembled.result.retry_frame_ids).toEqual(['html-page-failed', 'html-deadline'])
    expect(assembled.result.page_complete).toBe(false)
    expect(assembled.result.summary.coverage).toEqual({
      render_ok: 1,
      render_not_run: 2,
      page_rules_ok: 0,
      page_rules_skipped: 1,
      page_rules_not_run: 2,
    })

    // 2. Real runLintFrames with 1 mount + 8 x 1.3M HTML frames (> 10M page cap) targeting the mount frame
    const bigHtml = `<!doctype html><html><body>${'x'.repeat(1_300_000)}</body></html>`
    const canvasId = 'rc64-mount-over-page-cap'
    seedCanvas(canvasId, [
      { id: 'mount', name: 'Mounted App', html: mountMarkerHtml('/api/mounts/apps/demo/missing/?screen=Sample') },
      ...Array.from({ length: 8 }, (_, i) => ({ id: `big${i + 1}`, name: `Big ${i + 1}`, html: bigHtml })),
    ])
    const live = await runLintFrames({
      canvas: store.canvases.get(canvasId)!,
      pageId: 'p1',
      frame_ids: ['mount'],
    })
    expect(live.result.page_rules.scope).toBe('NOT-RUN')
    expect(live.result.page_rules.reason).toContain('10000000')
    expect(live.result.frames[0]).toMatchObject({
      frame_id: 'mount',
      status: 'NOT-RUN',
      page_rules: 'skipped',
      reason: 'not checked: lint.json: HTTP status 404',
    })
    expect(live.result.retry_frame_ids).toEqual([])
  })
})
