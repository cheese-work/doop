import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as actions from '../server/actions.ts'
import { compileCheckUrl, verifyMountCompile } from '../server/mountCompile.ts'
import { reloadEnv } from '../server/env.ts'
import { extensions, type ServerExtension } from '../server/extensions.ts'
import { buildMcpServer } from '../server/mcp.ts'
import { extraCompileToolNames, registerMountCompileTool } from '../server/mountCompile.ts'
import { commentPayload } from '../src/lib/commentPayload.ts'
import { mountCommentHit } from '../src/lib/mountComment.ts'
import type { MountNode } from '../src/lib/neutralMountBridge.ts'
import { store } from '../server/store.ts'
import type { Canvas, Frame, SourceRef } from '../shared/types.ts'

vi.mock('../server/db/persist.ts', () => ({
  appendPageAuthor: () => {},
  saveFrame: () => {},
  saveFrameNow: async () => {},
  saveCanvas: () => {},
  saveTask: () => {},
  readTasks: async () => ({ tasks: [], feedback: [] }),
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
vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))
vi.mock('../server/distill.ts', () => ({ onDecision: () => {} }))

const OWNER_ID = 'owner-1'
const CANVAS: Canvas = { id: 'c1', name: 'Compose', ownerId: OWNER_ID, createdAt: 0, updatedAt: 0, frames: [] }
const FRAME: Frame = {
  id: 'f1',
  canvasId: CANVAS.id,
  name: 'Compose screen',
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
  const client = new Client({ name: 'mount-compile-test', version: '1.0.0' })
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
let receivedAuth: Array<string | undefined> = []
let answer: { status: number; body: unknown; headers?: Record<string, string> } = { status: 200, body: { ok: true } }
async function startUpstream(): Promise<string> {
  received = []
  receivedAuth = []
  upstream = createServer((req: IncomingMessage, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, body: raw ? JSON.parse(raw) : null })
      receivedAuth.push(req.headers.authorization)
      res.writeHead(answer.status, { 'Content-Type': 'application/json', ...answer.headers })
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

describe('verifyMountCompile', () => {
  it('builds the compile-check URL from the upstream, whatever its trailing slashes', () => {
    expect(compileCheckUrl('https://up.test/')).toBe('https://up.test/compile-check')
    expect(compileCheckUrl('https://up.test/base//')).toBe('https://up.test/base/compile-check')
  })

  it('fails closed when no upstream is set, without calling anything', async () => {
    const fetchImpl = vi.fn()
    const r = await verifyMountCompile({ app: 'demo', files: FILES }, { upstreamUrl: undefined, fetchImpl })
    expect(r).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('MOUNT_UPSTREAM_URL') })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('forwards { app, files } to /compile-check and passes the verdict on', async () => {
    const base = await startUpstream()
    expect(await verifyMountCompile({ app: 'demo', files: FILES }, { upstreamUrl: base })).toEqual({
      kind: 'verdict',
      ok: true,
    })
    expect(received).toEqual([{ method: 'POST', url: '/compile-check', body: { app: 'demo', files: FILES } }])
    const errors = [{ path: FILES[0]!.path, line: 3, message: 'Unresolved reference: Foo' }]
    answer = { status: 200, body: { ok: false, errors } }
    expect(await verifyMountCompile({ app: 'demo', files: FILES }, { upstreamUrl: base })).toEqual({
      kind: 'verdict',
      ok: false,
      errors,
    })
  })

  it('treats a 422 verdict as a compile failure, but a 500 or a body without ok as unverified', async () => {
    const base = await startUpstream()
    answer = { status: 422, body: { ok: false, errors: ['e1'] } }
    expect(await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toEqual({
      kind: 'verdict',
      ok: false,
      errors: ['e1'],
    })
    answer = { status: 500, body: 'boom' }
    expect(await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toMatchObject({
      kind: 'unavailable',
      message: expect.stringContaining('HTTP 500'),
    })
    answer = { status: 500, body: { ok: true } }
    expect(await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toMatchObject({
      kind: 'unavailable',
      message: expect.stringContaining('HTTP 500'),
    })
    answer = { status: 200, body: { fine: true } }
    expect(await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toMatchObject({
      kind: 'unavailable',
    })
  })

  it('sends Authorization: Bearer <token> on /compile-check when a token is given, and none otherwise', async () => {
    const base = await startUpstream()
    await verifyMountCompile({ app: 'demo', files: FILES }, { upstreamUrl: base, token: 'tok-123' })
    await verifyMountCompile({ app: 'demo', files: FILES }, { upstreamUrl: base })
    await verifyMountCompile({ app: 'demo', files: FILES }, { upstreamUrl: base, token: '   ' })
    expect(receivedAuth).toEqual(['Bearer tok-123', undefined, undefined])
  })

  it('reports 401/403/404/413/500/502/503/504 with an upstream error code as unavailable, never an empty verdict', async () => {
    const base = await startUpstream()
    for (const [status, error] of [
      [401, 'unauthorized'],
      [403, 'compile_disabled'],
      [404, 'not_found'],
      [413, 'too_large'],
      [500, 'internal'],
      [502, 'bad_gateway'],
      [503, 'compile_unavailable'],
      [504, 'timeout'],
    ] as const) {
      answer = { status, body: { ok: false, error } }
      const r = await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base, token: 't' })
      expect(r.kind).toBe('unavailable')
      expect(r).toMatchObject({ message: expect.stringContaining(`HTTP ${status}`) })
      expect(r).toMatchObject({ message: expect.stringContaining(error) })
    }
  })

  it('treats a 200 { ok: false, error } without an errors array as unavailable, but keeps real diagnostics', async () => {
    const base = await startUpstream()
    answer = { status: 200, body: { ok: false, error: 'unauthorized' } }
    expect(await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toMatchObject({
      kind: 'unavailable',
      message: expect.stringContaining('unauthorized'),
    })
    const errors = [{ file: 'Screen.kt', line: 3, message: 'Unresolved reference: Foo', fixHint: 'import Foo' }]
    answer = { status: 200, body: { ok: false, errors } }
    expect(await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toEqual({
      kind: 'verdict',
      ok: false,
      errors,
    })
    answer = { status: 422, body: { ok: false, errors } }
    expect(await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base })).toEqual({
      kind: 'verdict',
      ok: false,
      errors,
    })
  })

  it('does not follow a redirect: a 302 is unavailable, and the bearer goes to no other URL', async () => {
    const base = await startUpstream()
    answer = { status: 302, body: { ok: true }, headers: { Location: `${base}/health` } }
    const r = await verifyMountCompile({ app: 'a', files: FILES }, { upstreamUrl: base, token: 'tok' })
    expect(r).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('HTTP 302') })
    expect(received.map((x) => x.url)).toEqual(['/compile-check'])
    expect(receivedAuth).toEqual(['Bearer tok'])
  })

  it('treats an unreachable upstream as unverified', async () => {
    const r = await verifyMountCompile(
      { app: 'a', files: FILES },
      { upstreamUrl: 'http://127.0.0.1:1', timeoutMs: 2000 },
    )
    expect(r).toMatchObject({ kind: 'unavailable', message: expect.stringContaining('could not be reached') })
  })
})

describe('MCP verify_mount_compile', () => {
  it('waits MOUNT_COMPILE_TIMEOUT_MS for the verdict, not a fixed limit', async () => {
    const base = await startUpstream()
    vi.stubEnv('MOUNT_UPSTREAM_URL', base)
    vi.stubEnv('MOUNT_COMPILE_TIMEOUT_MS', '4321')
    reloadEnv()
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const { client, close } = await connect()
    try {
      const r = await call(client, 'verify_mount_compile', { app: 'demo', files: FILES })
      expect(r.parsed).toEqual({ ok: true })
      /* the verdict request carries the configured bound; the 120 s helper default would be 120000 */
      expect(timeout).toHaveBeenCalledWith(4321)
      expect(timeout).not.toHaveBeenCalledWith(120_000)

      /* unset, the env default (the proxy's 90 s) applies, still not 120 s */
      timeout.mockClear()
      vi.stubEnv('MOUNT_COMPILE_TIMEOUT_MS', '')
      reloadEnv()
      await call(client, 'verify_mount_compile', { app: 'demo', files: FILES })
      expect(timeout).toHaveBeenCalledWith(90_000)
      expect(timeout).not.toHaveBeenCalledWith(120_000)
    } finally {
      timeout.mockRestore()
      await close()
    }
  })

  it('sends MOUNT_COMPILE_TOKEN as a Bearer header, and turns an upstream 401 into a tool error', async () => {
    const base = await startUpstream()
    vi.stubEnv('MOUNT_UPSTREAM_URL', base)
    vi.stubEnv('MOUNT_COMPILE_TOKEN', '  secret-token  ')
    reloadEnv()
    const { client, close } = await connect()
    try {
      const pass = await call(client, 'verify_mount_compile', { app: 'demo', files: FILES })
      expect(pass.parsed).toEqual({ ok: true })
      expect(receivedAuth).toEqual(['Bearer secret-token'])

      answer = { status: 401, body: { ok: false, error: 'unauthorized' } }
      const denied = await call(client, 'verify_mount_compile', { app: 'demo', files: FILES })
      expect(denied.isError).toBe(true)
      expect(denied.raw).toContain('HTTP 401')
      expect(denied.raw).toContain('unauthorized')
      expect(denied.raw).not.toContain('secret-token')
    } finally {
      await close()
    }
  })

  it('is registered as a read-only tool taking app and files', async () => {
    const { client, close } = await connect()
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name === 'verify_mount_compile')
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
      const r = await call(client, 'verify_mount_compile', { app: 'demo', files: FILES })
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
      const pass = await call(client, 'verify_mount_compile', { app: 'demo', files: FILES })
      expect(pass.isError).toBeFalsy()
      expect(pass.parsed).toEqual({ ok: true })
      expect(received[0]).toEqual({ method: 'POST', url: '/compile-check', body: { app: 'demo', files: FILES } })

      const errors = [{ path: FILES[0]!.path, line: 1, column: 5, message: 'Expecting a top level declaration' }]
      answer = { status: 200, body: { ok: false, errors } }
      const fail = await call(client, 'verify_mount_compile', { app: 'demo', files: FILES })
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
      const bad = await call(client, 'verify_mount_compile', {
        app: 'demo',
        files: [{ path: '../etc/passwd', content: 'x' }],
      })
      expect(bad.isError).toBe(true)
      const empty = await call(client, 'verify_mount_compile', { app: 'demo', files: [] })
      expect(empty.isError).toBe(true)
      expect(received).toEqual([])
    } finally {
      await close()
    }
  })
})

describe('MCP compile gate under an integration-chosen name', () => {
  it('an extension registers the same neutral handler under its own tool name', async () => {
    const base = await startUpstream()
    const extension: ServerExtension = {
      id: 'test-compile-alias',
      registerMcpTools: (server, helpers) =>
        registerMountCompileTool(server, helpers, { name: 'verify_alias_compile', upstreamUrl: () => base }),
    }
    extensions.push(extension)
    const { client, close } = await connect()
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toEqual(
        expect.arrayContaining(['verify_alias_compile', 'verify_mount_compile']),
      )
      const errors = [{ path: FILES[0]!.path, line: 2, message: 'Unresolved reference' }]
      answer = { status: 422, body: { ok: false, errors } }
      const fail = await call(client, 'verify_alias_compile', { app: 'demo', files: FILES })
      expect(fail.isError).toBeFalsy()
      expect(fail.parsed).toEqual({ ok: false, errors })
      answer = { status: 200, body: { ok: true } }
      expect((await call(client, 'verify_alias_compile', { app: 'demo', files: FILES })).parsed).toEqual({ ok: true })
      expect(received.map((r) => r.url)).toEqual(['/compile-check', '/compile-check'])
    } finally {
      extensions.splice(extensions.indexOf(extension), 1)
      await close()
    }
  })
})

describe('MCP compile gate under deployment-configured names', () => {
  it('parses the list: trimmed, well-formed, once each, never the default', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(
      extraCompileToolNames(
        ' verify_alias_compile, verify_other_compile ,verify_alias_compile,verify_mount_compile,Bad-Name,,x',
      ),
    ).toEqual(['verify_alias_compile', 'verify_other_compile'])
    expect(extraCompileToolNames(undefined)).toEqual([])
    expect(extraCompileToolNames('')).toEqual([])
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  it('with no configuration only the neutral name is listed', async () => {
    vi.stubEnv('MOUNT_COMPILE_TOOL_NAMES', '')
    reloadEnv()
    const { client, close } = await connect()
    try {
      const names = (await client.listTools()).tools.map((t) => t.name)
      expect(names).toContain('verify_mount_compile')
      expect(names.filter((n) => n.startsWith('verify_') && n.endsWith('_compile'))).toEqual(['verify_mount_compile'])
    } finally {
      await close()
    }
  })

  it('MOUNT_COMPILE_TOOL_NAMES adds the names, with no extension injected: unset upstream, success and diagnostics', async () => {
    vi.stubEnv('MOUNT_COMPILE_TOOL_NAMES', 'verify_alias_compile,verify_other_compile')
    vi.stubEnv('MOUNT_UPSTREAM_URL', '')
    reloadEnv()
    const { client, close } = await connect()
    try {
      const names = (await client.listTools()).tools.map((t) => t.name)
      expect(names).toEqual(
        expect.arrayContaining(['verify_mount_compile', 'verify_alias_compile', 'verify_other_compile']),
      )

      const unset = await call(client, 'verify_alias_compile', { app: 'demo', files: FILES })
      expect(unset.isError).toBe(true)
      expect(unset.raw).toContain('MOUNT_UPSTREAM_URL')

      const base = await startUpstream()
      vi.stubEnv('MOUNT_UPSTREAM_URL', base)
      reloadEnv()
      const ok = await call(client, 'verify_alias_compile', { app: 'demo', files: FILES })
      expect(ok.isError).toBeFalsy()
      expect(ok.parsed).toEqual({ ok: true })

      const errors = [{ path: FILES[0]!.path, line: 4, column: 1, message: 'Unresolved reference' }]
      answer = { status: 422, body: { ok: false, errors } }
      const fail = await call(client, 'verify_other_compile', { app: 'demo', files: FILES })
      expect(fail.isError).toBeFalsy()
      expect(fail.parsed).toEqual({ ok: false, errors })
      expect(received.map((r) => r.url)).toEqual(['/compile-check', '/compile-check'])
    } finally {
      await close()
    }
  })
})

describe('get_comments on a layer-pinned mount comment', () => {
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
      decisions: new Map([[CANVAS.id, []]]),
      proposals: new Map(),
    })
    actions.setComments(CANVAS.id, [])
    vi.spyOn(store, 'getFrame').mockImplementation((id: string) => (id === FRAME.id ? FRAME : undefined))
  })

  const TITLE: MountNode = {
    id: 'Screen.kt:22:Text#0',
    name: 'Text',
    kind: 'composable',
    sourceRef: 'app/src/main/kotlin/Screen.kt:22',
    bounds: { x: 24, y: 40, width: 200, height: 30 },
    ownership: 'LOCAL',
    usedInCount: 1,
    props: {},
    children: [],
  }

  it('keeps mount:<nodeId>, the snippet and the sourceRef from the click to get_comments, then reply and resolve', async () => {
    /* the client side, unchanged: the Comment-tool hit on the layer, then the body FrameView posts */
    const hit = mountCommentHit([TITLE], { x: 30, y: 50 }, 320, 480)!
    const body = commentPayload(hit, 'Title is too small')
    expect(body.selector).toBeUndefined()
    /* the server side: what POST /api/frames/:id/comments hands addElementComment */
    const created = await actions.addElementComment(FRAME.id, body, 'Designer')
    expect(created).toMatchObject({ snippet: 'app/src/main/kotlin/Screen.kt:22', x: 30, y: 50 })
    expect(created?.elementId).toBeUndefined()
    const { client, close } = await connect()
    try {
      const read = await call(client, 'get_comments', { canvas_id: CANVAS.id, agent_name: 'Claude' })
      expect(read.isError).toBeFalsy()
      const list = read.parsed as Array<{ id: string; text: string; snippet: string; sourceRef?: SourceRef }>
      const found = list.find((c) => c.id === created!.id)
      expect(found?.text).toBe('Title is too small')
      expect(found?.snippet).toBe('app/src/main/kotlin/Screen.kt:22')
      expect(found?.sourceRef).toMatchObject({
        selector: 'mount:Screen.kt:22:Text#0',
        nodeId: 'Screen.kt:22:Text#0',
        file: 'app/src/main/kotlin/Screen.kt',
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

describe('format_mount_code (RC-524)', () => {
  const ORIGINAL = 'fun A() {\n    Box(  Modifier )\n    Text(title)\n}\n'
  const EDITED = ORIGINAL.replace('title', 'name, color')
  const FORMATTED = 'fun A() {\n    Box(Modifier)\n    Text(\n        name,\n        color,\n    )\n}\n'
  const ARGS = { app: 'demo', path: 'ui/A.kt', content: EDITED }

  async function format(args: Record<string, unknown>) {
    const base = await startUpstream()
    vi.stubEnv('MOUNT_UPSTREAM_URL', base)
    vi.stubEnv('MOUNT_COMPILE_TOKEN', 'secret')
    reloadEnv()
    const mcp = await connect()
    try {
      return await call(mcp.client, 'format_mount_code', args)
    } finally {
      await mcp.close()
    }
  }

  it('formats the changed statement alone, with the host token', async () => {
    answer = { status: 200, body: { ok: true, content: FORMATTED } }
    const r = await format({ ...ARGS, original: ORIGINAL })
    expect(r.parsed).toEqual({
      content: 'fun A() {\n    Box(  Modifier )\n    Text(\n        name,\n        color,\n    )\n}\n',
    })
    expect(received).toEqual([{ method: 'POST', url: '/format', body: ARGS }])
    expect(receivedAuth).toEqual(['Bearer secret'])
  })

  it.each([
    ['joined onto return', 'fun A() {\n    return\n    g()\n}\n', 'fun A() {\n    return g()\n}\n'],
    ['split off return', 'fun A() {\n    return g()\n}\n', 'fun A() {\n    return\n    g()\n}\n'],
  ])('writes a call %s: the line break is code', async (_, original, content) => {
    answer = { status: 200, body: { ok: true, content } }
    expect((await format({ ...ARGS, content, original })).parsed).toEqual({ content })
  })

  it('returns the whole file formatted when there is no original', async () => {
    answer = { status: 200, body: { ok: true, content: FORMATTED } }
    expect((await format(ARGS)).parsed).toEqual({ content: FORMATTED })
  })

  it('returns no content for an answer that changes the code, or a refusal', async () => {
    answer = { status: 200, body: { ok: true, content: FORMATTED.replace('color', 'colour') } }
    expect(await format(ARGS)).toMatchObject({ isError: true, raw: expect.stringContaining('changed the code') })
    answer = { status: 422, body: { error: 'unformattable' } }
    expect(await format(ARGS)).toMatchObject({ isError: true, raw: expect.stringContaining('unformattable') })
  })

  it('refuses a path outside the repository without calling the host', async () => {
    const r = await format({ ...ARGS, path: '../A.kt' })
    expect(r.isError).toBe(true)
    expect(received).toEqual([])
  })
})
