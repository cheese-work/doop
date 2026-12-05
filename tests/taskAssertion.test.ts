import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/* Signed task assertions (`dta1.<claims>.<signature>`) and task-identity verifier wiring. */
const appendPageAuthor = vi.hoisted(() => vi.fn())
vi.mock('../server/db/persist.ts', () => {
  const noop = () => undefined
  return {
    deleteCanvas: noop,
    deleteFrame: noop,
    deleteGuideline: noop,
    deleteMember: noop,
    deleteReference: noop,
    saveActivity: noop,
    saveCanvas: noop,
    saveCanvasCopy: noop,
    saveFeedback: noop,
    saveFrame: noop,
    appendPageAuthor,
    saveFrameVersion: noop,
    saveGuideline: noop,
    saveMember: noop,
    savePageCopy: noop,
    saveReference: noop,
    saveTask: noop,
  }
})
vi.mock('../server/resident.ts', () => ({ onFeedback: () => {} }))
vi.mock('../server/agentKeys.ts', () => ({
  isAgentKeySecret: (bearer: string) => bearer.startsWith('dpk_'),
  verifyAgentKey: async (bearer: string) => (bearer === 'dpk_test' ? { userId: 'alice' } : null),
}))
vi.mock('../server/auth.ts', () => ({
  auth: { api: { getMcpSession: async () => null } },
  getUserName: async () => 'Alice',
  isBanned: async () => false,
}))
vi.mock('../server/analytics.ts', () => ({
  capture: () => {},
  captureThrottled: () => {},
}))

import { handleMcpRequest } from '../server/mcp.ts'
import { store } from '../server/store.ts'
import {
  assertionIdentity,
  httpTaskRunsSource,
  parseAssertionKeys,
  plugTaskAssertions,
  resolveRequestTask,
  setTaskAssertionKeys,
  taskAssertionsOn,
  verifyTaskAssertion,
  type AssertionClaims,
  type TaskLivenessSource,
  type TaskRunStatusRow,
} from '../server/taskAssertion.ts'
import { mcpAgentWriteContext, PolicyRefused, setTaskIdentityVerifier, systemContext } from '../server/writePolicy.ts'
import { TASK_ASSERTION_HEADER, TASK_ID_HEADER } from '../shared/pageIssue.ts'
import { canvasPages } from '../shared/pages.ts'

const vector = JSON.parse(readFileSync(new URL('./fixtures/taskAssertionVector.json', import.meta.url), 'utf8')) as {
  public_key_b64: string
  claims: AssertionClaims
  token: string
}
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')
const spkiKey = (b64: string): KeyObject =>
  createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(b64, 'base64')]), format: 'der', type: 'spki' })
const vectorKeys = () => new Map<string, KeyObject>([['k1', spkiKey(vector.public_key_b64)]])
const AT = (vector.claims.iat + 10) * 1000

const TASK = '01a21aa0-ea3b-7520-91b3-2baddf87460e'
const AGENT = '01a1eb58-065f-792c-8091-537562f55162'
const ISSUE_A = '01a1d642-a8dd-75cd-886c-97d80b9e0048'
const ISSUE_B = '01a1d675-5861-786e-8567-3a074a37c386'
const PROJECT = '01a1eb14-c85e-762d-b0a6-f2a6d4c91254'
const WORKSPACE = 'f2b734e0-b6de-4414-8a27-a2f69b0ef843'

const pair = generateKeyPairSync('ed25519')
const rawPublic = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
const keysFor = (kid: string) => new Map<string, KeyObject>([[kid, spkiKey(rawPublic.toString('base64'))]])
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url')

function mint(over: Partial<AssertionClaims> = {}, kid = 'kt') {
  const now = Math.floor(Date.now() / 1000)
  const claims: AssertionClaims = {
    v: 1,
    kid,
    aud: 'doop',
    wid: WORKSPACE,
    tid: TASK,
    aid: AGENT,
    iid: ISSUE_A,
    pid: PROJECT,
    prv: 'claude',
    mdl: 'claude-sonnet-5-5',
    iat: now,
    exp: now + 86400,
    ...over,
  }
  const p = b64u(JSON.stringify(claims))
  const signed = `dta1.${p}`
  return `${signed}.${b64u(sign(null, Buffer.from(signed), pair.privateKey))}`
}

const run = (over: Partial<TaskRunStatusRow> = {}): TaskRunStatusRow => ({
  id: TASK,
  status: 'running',
  agentId: AGENT,
  ...over,
})
const source = (runs: TaskRunStatusRow[]): TaskLivenessSource => ({ issueRuns: async () => runs })

beforeEach(() => {
  appendPageAuthor.mockClear()
  for (const canvas of store.allCanvases()) store.deleteCanvas(systemContext(), canvas.id)
  setTaskIdentityVerifier(undefined)
  setTaskAssertionKeys(undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  setTaskIdentityVerifier(undefined)
  setTaskAssertionKeys(undefined)
})

describe('shared test vector', () => {
  it('verifies and yields the exact signed claims', () => {
    expect(verifyTaskAssertion(vector.token, vectorKeys(), AT)).toEqual(vector.claims)
  })

  it('fails when one byte of the payload or signature changes', () => {
    const [prefix, p, s] = vector.token.split('.') as [string, string, string]
    const flip = (str: string, at: number) => str.slice(0, at) + (str[at] === 'A' ? 'B' : 'A') + str.slice(at + 1)
    expect(() => verifyTaskAssertion(`${prefix}.${flip(p, 20)}.${s}`, vectorKeys(), AT)).toThrow()
    expect(() => verifyTaskAssertion(`${prefix}.${p}.${flip(s, 10)}`, vectorKeys(), AT)).toThrow()
  })

  it('fails once the token is past exp, or when its kid is unknown', () => {
    expect(() => verifyTaskAssertion(vector.token, vectorKeys(), (vector.claims.exp + 1) * 1000)).toThrow(/expired/)
    expect(() =>
      verifyTaskAssertion(vector.token, new Map<string, KeyObject>([['other', spkiKey(vector.public_key_b64)]]), AT),
    ).toThrow(/kid/)
  })
})

describe('verification rules', () => {
  it('accepts a freshly minted token', () => {
    expect(verifyTaskAssertion(mint(), keysFor('kt'))).toMatchObject({ tid: TASK, aid: AGENT, iid: ISSUE_A })
  })
  it('refuses an unknown kid', () => {
    expect(() => verifyTaskAssertion(mint({}, 'kx'), keysFor('kt'))).toThrow(/kid/)
  })
  it('refuses a wrong aud', () => {
    expect(() => verifyTaskAssertion(mint({ aud: 'other' }), keysFor('kt'))).toThrow(/aud/)
  })
  it('refuses a wrong version', () => {
    expect(() => verifyTaskAssertion(mint({ v: 2 as 1 }), keysFor('kt'))).toThrow(/version/)
  })
  it('refuses an expired token', () => {
    const now = Math.floor(Date.now() / 1000)
    expect(() => verifyTaskAssertion(mint({ iat: now - 200, exp: now - 100 }), keysFor('kt'))).toThrow(/expired/)
  })
  it('refuses an iat more than 60 s ahead, and accepts one 30 s ahead', () => {
    const now = Math.floor(Date.now() / 1000)
    expect(() => verifyTaskAssertion(mint({ iat: now + 120 }), keysFor('kt'))).toThrow(/future/)
    expect(verifyTaskAssertion(mint({ iat: now + 30 }), keysFor('kt'))).toBeTruthy()
  })
  it('refuses a signature made by another key under a known kid', () => {
    const other = generateKeyPairSync('ed25519')
    const signed = `dta1.${b64u(JSON.stringify({ ...JSON.parse(Buffer.from(mint().split('.')[1]!, 'base64url').toString()) }))}`
    const forged = `${signed}.${b64u(sign(null, Buffer.from(signed), other.privateKey))}`
    expect(() => verifyTaskAssertion(forged, keysFor('kt'))).toThrow(/signature/)
  })
  it.each(['', 'dta1.', 'dta1.a', 'dta1.a.b.c', 'dta2.a.b', 'bearer x', 42, undefined])(
    'refuses a malformed token %j',
    (t) => {
      expect(() => verifyTaskAssertion(t, keysFor('kt'))).toThrow()
    },
  )
  it('refuses a token whose claim has the wrong type', () => {
    expect(() => verifyTaskAssertion(mint({ tid: 7 as unknown as string }), keysFor('kt'))).toThrow()
  })
})

describe('key list parsing', () => {
  it('holds at most 2 keys and only 32-byte public keys', () => {
    const k = rawPublic.toString('base64')
    expect(parseAssertionKeys(JSON.stringify({ a: k, b: k })).size).toBe(2)
    expect(() => parseAssertionKeys(JSON.stringify({ a: k, b: k, c: k }))).toThrow()
    expect(() => parseAssertionKeys(JSON.stringify({ a: 'AAAA' }))).toThrow()
    expect(() => parseAssertionKeys('not json')).toThrow()
    expect(() => parseAssertionKeys('{}')).toThrow()
  })
})

describe('liveness through issue task-runs', () => {
  const sampleClaims = (over: Partial<AssertionClaims> = {}): AssertionClaims => ({
    v: 1,
    kid: 'kt',
    aud: 'doop',
    wid: WORKSPACE,
    tid: TASK,
    aid: AGENT,
    iid: ISSUE_A,
    pid: PROJECT,
    prv: 'claude',
    mdl: 'claude-sonnet-5-5',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400,
    ...over,
  })
  it.each(['running', 'dispatched'])(
    'a %s task of the asserted agent is live, with claims mapped to TaskIdentity',
    async (status) => {
      expect(await assertionIdentity(sampleClaims(), source([run({ status })]))).toEqual({
        running: true,
        agentId: AGENT,
        issueId: ISSUE_A,
        projectId: PROJECT,
        provider: 'claude',
        model: 'claude-sonnet-5-5',
      })
    },
  )
  it.each(['completed', 'failed', 'cancelled', 'queued'])('a %s task fails', async (status) => {
    expect(await assertionIdentity(sampleClaims(), source([run({ status })]))).toBeUndefined()
  })
  it('a task row of another agent fails (agent_id mismatch)', async () => {
    expect(await assertionIdentity(sampleClaims(), source([run({ agentId: 'someone-else' })]))).toBeUndefined()
  })
  it('an unlisted task fails', async () => {
    expect(await assertionIdentity(sampleClaims(), source([run({ id: 'another-task' })]))).toBeUndefined()
  })
  it('a chat task (empty iid) has no issue runs to check and fails closed', async () => {
    expect(await assertionIdentity(sampleClaims({ iid: '' }), source([run()]))).toBeUndefined()
  })
  it('httpTaskRunsSource fetches /api/issues/{iid}/task-runs with bearer and workspace headers', async () => {
    let seenUrl = ''
    let seenHeaders: Record<string, string> = {}
    const fakeFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input)
      seenHeaders = (init?.headers ?? {}) as Record<string, string>
      return new Response(JSON.stringify([{ id: TASK, status: 'running', agent_id: AGENT }]), { status: 200 })
    }
    const client = httpTaskRunsSource(
      { apiUrl: 'https://tasks.example.test/', token: 'tok_secret', workspaceId: WORKSPACE },
      fakeFetch,
    )
    const rows = await client.issueRuns(ISSUE_A)
    expect(seenUrl).toBe(`https://tasks.example.test/api/issues/${ISSUE_A}/task-runs`)
    expect(seenHeaders).toEqual({ Authorization: 'Bearer tok_secret', 'X-Workspace-ID': WORKSPACE })
    expect(rows).toEqual([{ id: TASK, status: 'running', agentId: AGENT }])
  })
})

describe('plugging in at boot', () => {
  const settings = (over: Record<string, string | undefined> = {}) => ({
    DOOP_TASK_ASSERTION_KEYS: JSON.stringify({ kt: rawPublic.toString('base64') }),
    DOOP_TASK_API_URL: 'https://tasks.example.test',
    DOOP_TASK_API_TOKEN: 'tok_x',
    ...over,
  })
  it.each(['DOOP_TASK_ASSERTION_KEYS', 'DOOP_TASK_API_URL', 'DOOP_TASK_API_TOKEN'])(
    'does not plug in without %s: bare header passes through unchanged',
    async (name) => {
      expect(plugTaskAssertions(settings({ [name]: undefined }), source([run()]))).toBe(false)
      expect(taskAssertionsOn()).toBe(false)
      expect(await resolveRequestTask({ [TASK_ID_HEADER]: TASK })).toBe(TASK)
    },
  )
  it('does not plug in when the key list is malformed', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(plugTaskAssertions(settings({ DOOP_TASK_ASSERTION_KEYS: '{"a":"AAAA"}' }), source([run()]))).toBe(false)
    expect(taskAssertionsOn()).toBe(false)
  })
  it('plugs in when all three envs are valid', () => {
    expect(plugTaskAssertions(settings(), source([run()]))).toBe(true)
    expect(taskAssertionsOn()).toBe(true)
  })
})

function bound() {
  const sys = systemContext()
  const canvas = store.createCanvas('Workspace', 'alice')
  const first = canvasPages(canvas)[0]!
  store.setPages(sys, canvas.id, [first, { id: 'pb', name: 'B' }])
  store.setPageIssue(canvas.id, first.id, ISSUE_A, 'member')
  store.setPageIssue(canvas.id, 'pb', ISSUE_B, 'member')
  store.bindProject(sys, canvas.id, PROJECT)
  const fa = store.createFrame(sys, canvas.id, { name: 'fa', pageId: first.id, html: '<p>a</p>' }, 'x')!
  const fb = store.createFrame(sys, canvas.id, { name: 'fb', pageId: 'pb', html: '<p>b</p>' }, 'x')!
  return { canvas, firstPageId: first.id, fa, fb }
}

describe('/mcp request resolution and bound-page writes', () => {
  const plug = (runs: TaskRunStatusRow[] = [run()], workspaceId?: string) =>
    plugTaskAssertions(
      {
        DOOP_TASK_ASSERTION_KEYS: JSON.stringify({ kt: rawPublic.toString('base64') }),
        DOOP_TASK_API_URL: 'https://tasks.example.test',
        DOOP_TASK_API_TOKEN: 'tok_x',
        ...(workspaceId ? { DOOP_TASK_WORKSPACE_ID: workspaceId } : {}),
      },
      source(runs),
    )
  const contextFrom = async (headers: Record<string, string>) => {
    const resolvedTaskId = await resolveRequestTask(headers)
    return { resolvedTaskId, ctx: mcpAgentWriteContext(resolvedTaskId) }
  }

  it('a valid assertion writes on its own bound page and records provider and model in the author ledger', async () => {
    plug()
    const f = bound()
    const { resolvedTaskId, ctx } = await contextFrom({ [TASK_ASSERTION_HEADER]: mint() })
    expect(resolvedTaskId).toBe(TASK)
    expect(ctx).toMatchObject({
      verified: true,
      taskId: TASK,
      agentId: AGENT,
      issueId: ISSUE_A,
      projectId: PROJECT,
      provider: 'claude',
      model: 'claude-sonnet-5-5',
    })
    expect(store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toBeDefined()
    expect(appendPageAuthor).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'agent',
        agentId: AGENT,
        taskId: TASK,
        provider: 'claude',
        model: 'claude-sonnet-5-5',
        canvasId: f.canvas.id,
        pageId: f.firstPageId,
        frameId: f.fa.id,
        source: 'write',
      }),
    )
  })

  it("a valid assertion is refused on another issue's page", async () => {
    plug()
    const f = bound()
    const { ctx } = await contextFrom({ [TASK_ASSERTION_HEADER]: mint() })
    expect(() => store.updateFrame(ctx, f.fb.id, { html: '<p>x</p>' }, 'Designer')).toThrow(PolicyRefused)
    expect(store.getFrame(f.fb.id)?.html).toBe('<p>b</p>')
  })

  it('a workspace mismatch fails closed when DOOP_TASK_WORKSPACE_ID is set', async () => {
    plug([run()], '00000000-0000-0000-0000-000000000099')
    const f = bound()
    const { ctx } = await contextFrom({ [TASK_ASSERTION_HEADER]: mint() })
    expect(ctx.verified).toBeFalsy()
    expect(() => store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toThrow(PolicyRefused)
  })

  it('a bare task id is refused on a bound page when keys are set', async () => {
    plug()
    const f = bound()
    const { ctx } = await contextFrom({ [TASK_ID_HEADER]: TASK })
    expect(ctx.verified).toBeFalsy()
    expect(() => store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toThrow(PolicyRefused)
  })

  it('a bare id cannot borrow the cache a valid assertion filled moments earlier', async () => {
    plug()
    const f = bound()
    await contextFrom({ [TASK_ASSERTION_HEADER]: mint() })
    const { ctx } = await contextFrom({ [TASK_ID_HEADER]: TASK })
    expect(ctx.verified).toBeFalsy()
    expect(() => store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toThrow(PolicyRefused)
  })

  it('a bare id next to an assertion of another task does not win: the assertion decides', async () => {
    plug()
    const f = bound()
    const { ctx } = await contextFrom({
      [TASK_ASSERTION_HEADER]: mint({ iid: ISSUE_B }),
      [TASK_ID_HEADER]: TASK,
    })
    expect(ctx.issueId).toBe(ISSUE_B)
    expect(() => store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toThrow(PolicyRefused)
  })

  it.each([
    ['an expired token', () => mint({ iat: 1, exp: 2 })],
    ['a wrong aud', () => mint({ aud: 'x' })],
    ['an unknown kid', () => mint({}, 'kx')],
    ['garbage', () => 'dta1.x.y'],
  ])('%s leaves the actor unverified', async (_name, token) => {
    plug()
    const f = bound()
    const { ctx } = await contextFrom({ [TASK_ASSERTION_HEADER]: token() })
    expect(ctx.verified).toBeFalsy()
    expect(() => store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toThrow(PolicyRefused)
  })

  it('an assertion whose task ended is refused', async () => {
    plug([run({ status: 'completed' })])
    const f = bound()
    const { ctx } = await contextFrom({ [TASK_ASSERTION_HEADER]: mint() })
    expect(ctx.verified).toBeFalsy()
    expect(() => store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toThrow(PolicyRefused)
  })

  it('an assertion for a task of another agent (agent_id mismatch) is refused', async () => {
    plug([run({ agentId: 'someone-else' })])
    const f = bound()
    const { ctx } = await contextFrom({ [TASK_ASSERTION_HEADER]: mint() })
    expect(ctx.verified).toBeFalsy()
    expect(() => store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toThrow(PolicyRefused)
  })

  it('liveness endpoint error leaves the actor unverified', async () => {
    plugTaskAssertions(
      {
        DOOP_TASK_ASSERTION_KEYS: JSON.stringify({ kt: rawPublic.toString('base64') }),
        DOOP_TASK_API_URL: 'https://tasks.example.test',
        DOOP_TASK_API_TOKEN: 'tok_x',
      },
      {
        issueRuns: async () => {
          throw new Error('down')
        },
      },
    )
    const { ctx } = await contextFrom({ [TASK_ASSERTION_HEADER]: mint() })
    expect(ctx.verified).toBeFalsy()
  })

  it('with no keys the bare header passes through and nothing is verified', async () => {
    const f = bound()
    const { resolvedTaskId, ctx } = await contextFrom({ [TASK_ID_HEADER]: TASK, [TASK_ASSERTION_HEADER]: mint() })
    expect(resolvedTaskId).toBe(TASK)
    expect(ctx).toEqual({ kind: 'agent', taskId: TASK })
    expect(() => store.updateFrame(ctx, f.fa.id, { html: '<p>new</p>' }, 'Designer')).toThrow(PolicyRefused)
  })

  it('with no keys and no header an MCP agent keeps unbound canvases writable', async () => {
    const canvas = store.createCanvas('Scratch', 'alice')
    const frame = store.createFrame(systemContext(), canvas.id, { name: 'f', html: '<p>x</p>' }, 'x')!
    const { ctx } = await contextFrom({})
    expect(store.updateFrame(ctx, frame.id, { html: '<p>y</p>' }, 'Designer')).toBeDefined()
  })

  it('wires HTTP X-Doop-Task-Assertion through handleMcpRequest end to end', async () => {
    plug()
    const f = bound()
    const app = express()
    app.use(express.json())
    app.post('/mcp', (req, res) => {
      void handleMcpRequest(req, res)
    })
    const srv = http.createServer(app)
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()))
    const { port } = srv.address() as AddressInfo
    try {
      const callDelete = async (extraHeaders: Record<string, string>, frameId: string) => {
        const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: 'Bearer dpk_test',
            ...extraHeaders,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'delete_frame',
              arguments: { canvas_id: f.canvas.id, frame_id: frameId, agent_name: 'Designer' },
            },
          }),
        })
        return { status: res.status, json: (await res.json()) as { result?: { isError?: boolean; content?: unknown } } }
      }

      const refused = await callDelete({ [TASK_ID_HEADER]: TASK }, f.fa.id)
      expect(refused.status).toBe(200)
      expect(refused.json.result?.isError).toBe(true)
      expect(JSON.stringify(refused.json.result?.content)).toMatch(/policy_refused/)
      expect(store.getFrame(f.fa.id)).toBeDefined()

      const allowed = await callDelete({ [TASK_ASSERTION_HEADER]: mint() }, f.fa.id)
      expect(allowed.status).toBe(200)
      expect(allowed.json.result?.isError).toBeFalsy()
      expect(store.getFrame(f.fa.id)).toBeUndefined()
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  })
})
