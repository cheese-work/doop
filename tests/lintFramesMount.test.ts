import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { handleMcpRequest } from '../server/mcp.ts'
import { findBrowserPath } from '../server/screenshot.ts'
import { store } from '../server/store.ts'
import { UNSUPPORTED_MOUNT_REASON, runLintFrames } from '../server/lintFramesTool.ts'
import type { LintResult } from '../shared/frameLintResult.ts'
import { mountMarkerHtml } from '../shared/mountApps.ts'
import type { Frame } from '../shared/types.ts'

/* RC-64: `lint_frames` must distinguish unsupported mounted Compose/Wasm frames from clean HTML frames
   and skipped HTML frames, while continuing to warn on deliberately offset/clipped HTML frames at 320 px
   and passing a flexible HTML control cleanly. */

vi.mock('../server/db/persist.ts', () => ({
  appendPageAuthor: () => {},
  inheritedAuthors: () => [],
  saveCanvas: () => {},
  saveFrame: () => {},
  saveActivity: () => {},
}))
vi.mock('../server/auth.ts', () => ({
  auth: { api: { getMcpSession: async () => ({ userId: 'rc64-owner', clientId: null }) } },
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

const MOUNTED_COMPOSE_HTML = mountMarkerHtml('/api/mounts/apps/cooper/rc64/?screen=DailyCheckinClean')

let http: Server
let client: Client

beforeAll(async () => {
  const app = express()
  app.use(express.json({ limit: '1mb' }))
  app.all('/mcp', handleMcpRequest)
  http = createServer(app)
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  client = new Client({ name: 'rc64-lint-mount-test', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)))
})

afterAll(async () => {
  await client?.close()
  await new Promise((resolve) => http?.close(resolve))
})

function seedCanvas(id: string, frames: Array<Partial<Frame> & Pick<Frame, 'id' | 'name' | 'html'>>): void {
  store.canvases.set(id, {
    id,
    name: 'RC-64',
    ownerId: 'rc64-owner',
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
    expect(lintTool?.description).toContain('unsupported: mounted frame')
  })

  it('marks a mounted Compose frame NOT-RUN (unsupported) and page_rules skipped, never clean or retryable', async () => {
    seedCanvas('rc64-mount-only', [{ id: 'compose1', name: 'Daily Check-in (Compose)', html: MOUNTED_COMPOSE_HTML }])
    const reply = await client.callTool({
      name: 'lint_frames',
      arguments: { canvas_id: 'rc64-mount-only', agent_name: 'DevPool' },
    })
    const content = reply.content as Array<{ type: string; text?: string }>
    const body = JSON.parse(content.find((c) => c.type === 'text')!.text!) as LintResult

    expect(body.page_complete).toBe(false)
    expect(body.retry_frame_ids).toEqual([])
    expect(body.page_rules.scope).toBe('all frames except skipped')
    expect(body.page_rules.skipped).toEqual([{ frame_id: 'compose1', reason: 'unsupported: mounted frame' }])
    expect(body.summary.frames_ok).toBe(0)
    expect(body.summary.frames_not_run).toBe(1)
    expect(body.frames[0]).toMatchObject({
      frame_id: 'compose1',
      status: 'NOT-RUN',
      page_rules: 'skipped',
      reason: UNSUPPORTED_MOUNT_REASON,
      viewports: [],
      findings: [],
      page_findings: [],
    })
  })

  it.skipIf(!findBrowserPath())(
    'distinguishes offset warning (node + 320px), flexible clean HTML, and unsupported Compose mount in one real Chrome run',
    async () => {
      const canvasId = 'rc64-mixed-real'
      seedCanvas(canvasId, [
        { id: 'offset', name: 'Offset HTML', html: OFFSET_CLIPPED_HTML },
        { id: 'flexible', name: 'Flexible HTML', html: FLEXIBLE_CONTROL_HTML },
        { id: 'compose', name: 'Compose Mount', html: MOUNTED_COMPOSE_HTML },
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

      // 3. Mounted Compose frame is NOT-RUN (unsupported) and page_rules skipped, never false-clean
      expect(byId.compose?.status).toBe('NOT-RUN')
      expect(byId.compose?.page_rules).toBe('skipped')
      expect(byId.compose?.reason).toContain('unsupported: mounted frame')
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
})
