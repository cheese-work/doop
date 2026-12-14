import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as actions from '../server/actions.ts'
import { compileCheckUrl, verifyCooperCompile } from '../server/cooperCompile.ts'
import { reloadEnv } from '../server/env.ts'
import { buildMcpServer } from '../server/mcp.ts'
import { store } from '../server/store.ts'
import type { Canvas, Frame, SourceRef } from '../shared/types.ts'

vi.mock('../server/db/persist.ts', () => ({
  appendPageAuthor: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveCanvas: () => {},
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  saveNewComment: async () => {},
  findCommentRow: async () => undefined,
  loadCommentThread: async () => [],
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
}))
vi.mock('../server/resident.ts', () => ({ onFeedback: () => {} }))
vi.mock('../server/distill.ts', () => ({ onDecision: () => {} }))

const OWNER_ID = 'owner-1'
const CANVAS: Canvas = { id: 'c1', name: 'Cooper', ownerId: OWNER_ID, createdAt: 0, updatedAt: 0, frames: [] }
const FRAME: Frame = {
  id: 'f1',
  canvasId: CANVAS.id,
  name: 'Cooper screen',
  html: '<!doctype html><html><head><meta name="doop-extension-mount" content="https://x.test/m"></head><body></body></html>',
  x: 0,
  y: 0,
  width: 320,
  height: 480,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'alice',
}

interface CallResult {
  content: Array<{ type: string; text?: string }>
  isError?: boolean
}

async function connect() {
  const server = buildMcpServer('Test Owner', OWNER_ID)
  const client = new Client({ name: 'cooper-compile-test', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return {
    client,
    close: async () => {
      await client.close()
      await server.close()
    },
  }
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as unknown as CallResult
  const raw = result.content.map((b) => b.text ?? '').join('\n')
  let parsed: unknown = raw
  try {
    parsed = JSON.parse(raw)
  } catch {
    /* error text */
  }
  return { parsed, raw, isError: result.isError }
}

/* a stand-in for the mount upstream: records what /compile-check receives and answers as scripted */
let upstream: Server | undefined
let received: Array<{ method?: string; url?: string; body: unknown }> = []
let answer: { status: number; body: unknown } = { status: 200, body: { ok: true } }
async function startUpstream(): Promise<string> {
  received = []
  upstream = createServer((req: IncomingMessage, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null })
      res.writeHead(answer.status, { 'Content-Type': 'application/json' })
      res.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body))
    })
  })
  await new Promise<void>((r) => upstream!.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
}

const FILES = [{ path: 'app/src/main/kotlin/Screen.kt', content: 'fun Screen() {}' }]

beforeEach(() => {
  answer = { status: 200, body: { ok: true } }
})
afterEach(async () => {
  vi.unstubAllEnvs()
  reloadEnv()
  await new Promise<void>((r) => (upstream ? upstream.close(() => r()) : r()))
  upstream = undefined
})

describe('verifyCooperCompile', () => {
  it('builds the compile-check URL from the upstream, whatever its trailing slashes', () => {
    expect(compileCheckUrl('https://up.test/')).toBe('https://up.test/compile-check')
    expect(compileCheckUrl('https://up.test/base//')).toBe('https://up.test/base/compile-check')
  })

  it('fails closed when no upstream is set, without calling anything', async () => {
    const fetchImpl = vi.fn()
    const r = await verifyCooperCompile({ app: 'cooper', files: FILES }, { upstreamUrl: undefined, fetchImpl })
    expect(r).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('MOUNT_UPSTREAM_URL') })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('forwards { app, files } to /compile-check and passes the verdict on', async () => {
    const base = await startUpstream()
    expect(await verifyCooperCompile({ app: 'cooper', files: FILES }, { upstreamUrl: base })).toEqual({
      kind: 'verdict',
      ok: true,
    })
    expect(received).toEqual([{ method: 'POST', url: '/compile-check', body: { app: 'cooper', files: FILES } }])
    const errors = [{ path: FILES[0]!.path, line: 3, message: 'Unresolved reference: Foo' }]
    answer = { status: 200, body: { ok: false, errors } }
    expect(await verifyCooperCompile({ app: 'cooper', files: FILES }, { upstreamUrl: base })).toEqual({
      kind: 'verdict',
      ok: false,
      errors,
    })
  })

  it('treats a 422 verdict as a compile failure, but a 500 or a body without ok as unverified', async () => {
    const base = await startUpstream()
    answer = { status: 422, body: { ok: false, errors: ['e1'] } }
    expect(await verifyCooperCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toEqual({
      kind: 'verdict',
      ok: false,
      errors: ['e1'],
    })
    answer = { status: 500, body: 'boom' }
    expect(await verifyCooperCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toMatchObject({
      kind: 'unavailable',
      message: expect.stringContaining('HTTP 500'),
    })
    answer = { status: 200, body: { fine: true } }
    expect(await verifyCooperCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toMatchObject({
      kind: 'unavailable',
    })
  })

  it('treats an unreachable upstream as unverified', async () => {
    const r = await verifyCooperCompile(
      { app: 'a', files: FILES },
      { upstreamUrl: 'http://127.0.0.1:1', timeoutMs: 2000 },
    )
    expect(r).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('could not be reached') })
  })
})

describe('MCP verify_cooper_compile', () => {
  it('is registered as a read-only tool taking app and files', async () => {
    const { client, close } = await connect()
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name === 'verify_cooper_compile')
      expect(tool).toBeDefined()
      expect(tool!.annotations?.readOnlyHint).toBe(true)
      expect(new Set((tool!.inputSchema as { required?: string[] }).required)).toEqual(new Set(['app', 'files']))
    } finally {
      await close()
    }
  })

  it('is an error, not a pass, while MOUNT_UPSTREAM_URL is unset', async () => {
    vi.stubEnv('MOUNT_UPSTREAM_URL', '')
    reloadEnv()
    const { client, close } = await connect()
    try {
      const r = await call(client, 'verify_cooper_compile', { app: 'cooper', files: FILES })
      expect(r.isError).toBe(true)
      expect(r.raw).toContain('MOUNT_UPSTREAM_URL')
    } finally {
      await close()
    }
  })

  it('returns { ok: true } and { ok: false, errors } verbatim from the upstream', async () => {
    const base = await startUpstream()
    vi.stubEnv('MOUNT_UPSTREAM_URL', base)
    reloadEnv()
    const { client, close } = await connect()
    try {
      const pass = await call(client, 'verify_cooper_compile', { app: 'cooper', files: FILES })
      expect(pass.isError).toBeFalsy()
      expect(pass.parsed).toEqual({ ok: true })
      expect(received[0]).toEqual({ method: 'POST', url: '/compile-check', body: { app: 'cooper', files: FILES } })

      const errors = [{ path: FILES[0]!.path, line: 1, column: 5, message: 'Expecting a top level declaration' }]
      answer = { status: 200, body: { ok: false, errors } }
      const fail = await call(client, 'verify_cooper_compile', { app: 'cooper', files: FILES })
      expect(fail.isError).toBeFalsy()
      expect(fail.parsed).toEqual({ ok: false, errors })
    } finally {
      await close()
    }
  })

  it('refuses paths that climb out of the repo and empty file lists before calling the upstream', async () => {
    const base = await startUpstream()
    vi.stubEnv('MOUNT_UPSTREAM_URL', base)
    reloadEnv()
    const { client, close } = await connect()
    try {
      const bad = await call(client, 'verify_cooper_compile', {
        app: 'cooper',
        files: [{ path: '../etc/passwd', content: 'x' }],
      })
      expect(bad.isError).toBe(true)
      const empty = await call(client, 'verify_cooper_compile', { app: 'cooper', files: [] })
      expect(empty.isError).toBe(true)
      expect(received).toEqual([])
    } finally {
      await close()
    }
  })
})

describe('get_comments on a layer-pinned mount comment', () => {
  const REF: SourceRef = {
    file: 'app/src/main/kotlin/Screen.kt',
    line: 22,
    composable: 'Text',
    nodeId: 'Screen.kt:22:Text#0',
    boundsPx: { left: 24, top: 40, right: 224, bottom: 70 },
    imageWidthPx: 320,
    imageHeightPx: 480,
  }

  beforeEach(() => {
    vi.spyOn(store, 'getCanvas').mockImplementation((id: string) => (id === CANVAS.id ? CANVAS : undefined))
    vi.spyOn(actions, 'heartbeatAgent').mockImplementation(() => {})
    actions.wire(
      () => {},
      () => {},
    )
    actions.hydrateLogs({
      tasks: new Map(),
      feedback: new Map(),
      comments: new Map([[CANVAS.id, []]]),
      activity: new Map([[CANVAS.id, []]]),
      decisions: new Map([[CANVAS.id, []]]),
      proposals: new Map(),
    })
    vi.spyOn(store, 'getFrame').mockImplementation((id: string) => (id === FRAME.id ? FRAME : undefined))
  })

  it('hands Claude Desktop the nodeId and Kotlin location, then reply and resolve work on it', async () => {
    /* what FrameView posts for a mount click: no selector, the structured sourceRef and the point */
    const created = await actions.addElementComment(
      FRAME.id,
      { snippet: 'app/src/main/kotlin/Screen.kt:22', sourceRef: REF, x: 30, y: 50, text: 'Title is too small' },
      'Designer',
    )
    expect(created?.sourceRef).toEqual(REF)
    const { client, close } = await connect()
    try {
      const read = await call(client, 'get_comments', { canvas_id: CANVAS.id, agent_name: 'Claude' })
      expect(read.isError).toBeFalsy()
      const list = ((read.parsed as { comments?: unknown[] }).comments ?? read.parsed) as Array<{
        id: string
        text: string
        sourceRef?: SourceRef
      }>
      const found = list.find((c) => c.id === created!.id)
      expect(found?.text).toBe('Title is too small')
      expect(found?.sourceRef).toMatchObject({
        nodeId: 'Screen.kt:22:Text#0',
        file: REF.file,
        line: 22,
        composable: 'Text',
      })

      const reply = await call(client, 'reply_to_comment', {
        canvas_id: CANVAS.id,
        comment_id: created!.id,
        text: 'Bumped to 20sp in Screen.kt:22',
        agent_name: 'Claude',
      })
      expect(reply.isError).toBeFalsy()
      const resolved = await call(client, 'resolve_comment', {
        canvas_id: CANVAS.id,
        comment_id: created!.id,
        agent_name: 'Claude',
      })
      expect(resolved.isError).toBeFalsy()
    } finally {
      await close()
    }
  })
})
