import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script, no type declarations
import * as liftScript from '../scripts/deploy-lift.mjs'
// @ts-expect-error plain .mjs script, no type declarations
import { kindOf } from '../scripts/deploy-marker.mjs'

const { admitDispatcher, approvalRefusal, approve, captureMarker, ictTime, lift, parseList, readApprovals } = liftScript

/* CHE-5551 (train S3b, plan CHE-5474 C-10.6 and C-10.7), approval moved to GitHub by RC-273. The lift is the only way
   back from a suspension. `approve` (hosted lift-admit) admits it only when the configured approver (Cheese) approved
   THIS run in the GitHub environment doop-lift, read back from the run's approvals, so a missing protection rule
   refuses rather than passes. `capture` (C00, before the approval wait) hands on the marker the approver approves;
   `lift` (C00, under the lock) then writes `clear:*` only when the marker that stands is exactly that captured value
   and C00 is quiescent and healthy; the marker is read again right before the write. A
   refused lift leaves the marker exactly as it was. A fake GitHub serves the run's approvals and records every call.
   No Multica server takes part. */
const REPO = 'cheese-work/doop'
const SHA = 'c'.repeat(40)
const SUSPENDED = 'suspended:' + '2'.repeat(32) + ':9:' + SHA + ':migrated'
const ARMED = 'armed:' + '1'.repeat(32) + ':8:' + SHA
const CLEAR = 'clear:' + '0'.repeat(32) + ':restore'
const CHEESE = 'congvc-dev'
const API = 'https://api.github.example'
const TOKEN = 'ghs_secret_actions_read_token'
const HEALTHZ = 'http://127.0.0.1:4400/healthz'
const DIGEST = 'sha256:' + 'a'.repeat(64)
const RUN_ID = '4242'
const NOW = new Date('2026-11-20T03:00:00Z') // 10:00:00 ICT

type Approval = Record<string, unknown>
/** One entry of GET /repos/{repo}/actions/runs/{run_id}/approvals, as GitHub answers it. */
const approvalOf = (over: Approval = {}): Approval => ({
  state: 'approved',
  comment: 'lift after the 22 Dec rollback',
  environments: [{ id: 1, name: 'doop-lift' }],
  user: { login: CHEESE, id: 7 },
  ...over,
})

type World = {
  marker: string | null
  /** What the approvals API answers on read n (1-based). */
  approvals?: (n: number) => { status: number; body?: unknown; text?: string } | 'throw'
  health?: number | 'throw'
  unreadableMarker?: boolean
  /** Runs after the n-th marker read; used to change the marker mid-lift. */
  afterMarkerRead?: (n: number, w: World) => void
}

function world(w: World) {
  const calls = { approvals: 0, marker: 0, health: 0, headers: [] as Record<string, string>[], writes: [] as string[] }
  // The marker is a file on the C00 host; this store stands in for it.
  const store = {
    read: async () => {
      calls.marker++
      if (w.unreadableMarker) throw new Error('EIO: cannot read the marker')
      const n = calls.marker
      const value = w.marker
      w.afterMarkerRead?.(n, w)
      return value
    },
    write: async (next: string) => {
      calls.writes.push(next)
      w.marker = next
    },
  }
  const fetchImpl = async (url: string, init: { headers?: Record<string, string> } = {}) => {
    if (url === HEALTHZ) {
      calls.health++
      if (w.health === 'throw') throw new Error('connect ECONNREFUSED')
      return { ok: (w.health ?? 200) === 200, status: w.health ?? 200, text: async () => '{"ok":true}' }
    }
    if (!new RegExp(`^${API}/repos/${REPO}/actions/runs/\\d+/approvals$`).test(url))
      throw new Error(`unexpected fetch ${url}`)
    calls.approvals++
    calls.headers.push(init.headers ?? {})
    const r = (
      w.approvals ?? ((): { status: number; body?: unknown; text?: string } => ({ status: 200, body: [approvalOf()] }))
    )(calls.approvals)
    if (r === 'throw') throw new Error('getaddrinfo ENOTFOUND api.github.example')
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      text: async () => r.text ?? JSON.stringify(r.body ?? []),
    }
  }
  /** The marker lift-marker captured before the approval: the one standing when the world starts. */
  return { w, calls, store, fetchImpl, captured: w.marker }
}

const goodFacts = { quiescent: true, digest: DIGEST, revision: SHA, containerHealth: 'healthy' }

function run(
  env: ReturnType<typeof world>,
  over: {
    facts?: Record<string, unknown>
    approver?: string
    lifter?: string
    runId?: string
    expected?: string | null
  } = {},
) {
  return lift({
    store: env.store,
    fetchImpl: env.fetchImpl,
    repo: REPO,
    runId: over.runId ?? RUN_ID,
    lifter: over.lifter ?? 'congvc-dev',
    approver: over.approver ?? CHEESE,
    expected: 'expected' in over ? over.expected : env.captured,
    healthzUrl: HEALTHZ,
    facts: over.facts ?? goodFacts,
    now: () => NOW,
  })
}
const approveIn = (env: ReturnType<typeof world>, over: { approver?: string; runId?: string } = {}) =>
  approve({
    fetchImpl: env.fetchImpl,
    api: API,
    repo: REPO,
    runId: over.runId ?? RUN_ID,
    token: TOKEN,
    approver: over.approver ?? CHEESE,
  })
const answer = (body: unknown) => () => ({ status: 200, body })

describe('the accepted lift (C-10.7)', () => {
  it('writes a new clear:<nonce>:<lift run id>, reads it back, and records the evidence', async () => {
    const env = world({ marker: SUSPENDED })
    const ev = await run(env)
    expect(ev.outcome).toBe('lifted')
    expect(env.calls.writes).toHaveLength(1)
    const written = env.calls.writes[0] ?? ''
    expect(written).toMatch(new RegExp(`^clear:[0-9a-f]{32}:${RUN_ID}$`))
    expect(kindOf(written)).toBe('clear')
    expect(env.w.marker).toBe(written)
    expect(ev).toMatchObject({
      outcome: 'lifted',
      lifter: 'congvc-dev',
      approver: CHEESE,
      approval_environment: 'doop-lift',
      lift_run_id: RUN_ID,
      marker_before: SUSPENDED,
      marker_after: written,
      health: { status: 200, url: HEALTHZ },
      quiescence: 'proven',
      digest: DIGEST,
      revision: SHA,
    })
    expect(ev.started_ict).toBe('2026-11-20 10:00:00 ICT')
    expect(ev.finished_ict).toBe('2026-11-20 10:00:00 ICT')
  })

  it('lifts an armed marker too (a train run that died leaves one)', async () => {
    expect((await run(world({ marker: ARMED }))).outcome).toBe('lifted')
  })

  it('asks GitHub nothing on C00: the approval was read back by lift-admit', async () => {
    const env = world({ marker: SUSPENDED })
    expect((await run(env)).outcome).toBe('lifted')
    expect(env.calls.approvals).toBe(0)
  })

  it('reads the marker again right before the write, after the health check', async () => {
    const order: string[] = []
    const env = world({ marker: SUSPENDED, afterMarkerRead: (n) => order.push(`marker${n}`) })
    const fetchHealth = env.fetchImpl
    env.fetchImpl = async (url: string, init?: { headers?: Record<string, string> }) => {
      order.push('health')
      return fetchHealth(url, init)
    }
    const base = env.store.write
    env.store.write = async (next: string) => {
      order.push('write')
      return base(next)
    }
    await run(env)
    // marker 1 decides; marker 2 is the re-read; marker 3 is writeMarker's own check.
    expect(order.indexOf('health')).toBeLessThan(order.indexOf('marker2'))
    expect(order.indexOf('marker2')).toBeLessThan(order.indexOf('write'))
    expect(order.filter((x) => x === 'write')).toHaveLength(1)
  })
})

/* Every refusal: nothing was written, and the marker is exactly as it was (or as another run left it). */
async function refused(
  env: ReturnType<typeof world>,
  over?: Parameters<typeof run>[1],
  reason?: RegExp,
  /** The marker that stands after: the one it was, unless another run changed it meanwhile. */
  standing?: string,
) {
  const before = standing ?? env.w.marker
  const ev = await run(env, over)
  expect(ev.outcome).toBe('refused')
  if (reason) expect(ev.reason).toMatch(reason)
  expect(env.calls.writes).toEqual([])
  expect(env.w.marker).toBe(before)
  return ev
}

describe('approve: the approval read back (RC-273, GitHub environment doop-lift)', () => {
  const refusedApproval = async (env: ReturnType<typeof world>, reason: RegExp, over?: { approver?: string }) => {
    const r = await approveIn(env, over)
    expect(r.approver).toBeUndefined()
    expect(r.reason).toMatch(reason)
  }

  it('admits the configured approver’s approval of doop-lift, and hands on the login', async () => {
    expect(await approveIn(world({ marker: SUSPENDED }))).toEqual({
      approver: CHEESE,
      comment: 'lift after the 22 Dec rollback',
    })
  })

  it('matches the approver login case-insensitively, as GitHub does', async () => {
    expect((await approveIn(world({ marker: SUSPENDED }), { approver: 'CongVC-Dev' })).approver).toBe(CHEESE)
  })

  it('reads this run’s approvals once, with the workflow token and the GitHub API headers', async () => {
    const env = world({ marker: SUSPENDED })
    const r = await approveIn(env)
    expect(env.calls.approvals).toBe(1)
    expect(env.calls.headers[0]?.Authorization).toBe(`Bearer ${TOKEN}`)
    expect(env.calls.headers[0]?.Accept).toBe('application/vnd.github+json')
    expect(JSON.stringify(r)).not.toContain(TOKEN)
  })

  it('no approval at all: the environment has no required reviewer, so the job ran unapproved', async () => {
    await refusedApproval(world({ marker: SUSPENDED, approvals: answer([]) }), /no approval/)
  })

  it.each([
    ['no such run (404)', () => ({ status: 404 })],
    ['server error', () => ({ status: 500, text: 'boom' })],
    ['forbidden (the token lacks actions: read)', () => ({ status: 403 })],
    ['unauthorized', () => ({ status: 401 })],
    ['not JSON', () => ({ status: 200, text: '<html>' })],
    ['an object, not a list', () => ({ status: 200, body: { state: 'approved' } })],
    ['the network fails', () => 'throw' as const],
  ])('unreadable approvals: %s', async (_name, approvals) => {
    await refusedApproval(world({ marker: SUSPENDED, approvals }), /unreadable|no such run/)
  })

  it('approved by someone who is not the configured approver', async () => {
    await refusedApproval(
      world({ marker: SUSPENDED, approvals: answer([approvalOf({ user: { login: 'mallory' } })]) }),
      /mallory.*not the configured approver/,
    )
  })

  it('approved by the approver, but for another environment', async () => {
    const other = approvalOf({ environments: [{ id: 2, name: 'c00-readback-delay' }] })
    await refusedApproval(world({ marker: SUSPENDED, approvals: answer([other]) }), /no approval/)
  })

  it.each(['rejected', 'pending', 'APPROVED', '', undefined])('state %j is not an approval', async (state) => {
    await refusedApproval(world({ marker: SUSPENDED, approvals: answer([approvalOf({ state })]) }), /approval/)
  })

  it('a rejection of doop-lift refuses even beside an approval', async () => {
    const body = [approvalOf(), approvalOf({ state: 'rejected', user: { login: 'reviewer-2' } })]
    await refusedApproval(world({ marker: SUSPENDED, approvals: answer(body) }), /rejected/)
  })

  it.each([
    ['no user', approvalOf({ user: null })],
    ['no login', approvalOf({ user: { id: 7 } })],
    ['no environments', approvalOf({ environments: undefined })],
    ['a null entry', null],
  ])('a malformed entry (%s) is not an approval', async (_n, entry) => {
    await refusedApproval(world({ marker: SUSPENDED, approvals: answer([entry]) }), /approval/)
  })

  it('no configured approver refuses everything', async () => {
    await refusedApproval(world({ marker: SUSPENDED }), /approver/, { approver: '' })
  })
})

describe('refused on C00: no approval handed on by lift-admit', () => {
  it.each(['', 'x; rm -rf /', 'a'.repeat(40)])('approver %j is not a login', async (approver) => {
    await refused(world({ marker: SUSPENDED }), { approver }, /no approval/)
  })
})

describe('refused: the marker (C-10.7)', () => {
  /* ReviewMan P1 (RC-273 round 1): lift 101 is dispatched while train run 100 holds `armed:*`; lift-marker captures
     that, Cheese approves it, then run 100 rolls back (`suspended:*` by run 100, an older run id) and finishes before
     the busy check. The approval never saw that suspension, so the lift must not clear it. */
  const ARMED_100 = 'armed:' + '4'.repeat(32) + ':100:' + SHA
  const SUSPENDED_100 = 'suspended:' + '5'.repeat(32) + ':100:' + SHA + ':rollback-rollback'

  it('the marker changed after it was captured for the approval (an older run suspended it): refused, zero writes', async () => {
    const env = world({ marker: SUSPENDED_100 })
    const ev = await refused(env, { runId: '101', expected: ARMED_100 }, /not the marker that was approved/)
    expect(ev.marker_approved).toBe(ARMED_100)
    expect(ev.marker_before).toBe(SUSPENDED_100)
  })

  it('the marker captured for the approval still stands: lifted', async () => {
    const env = world({ marker: ARMED_100 })
    const ev = await run(env, { runId: '101', expected: ARMED_100 })
    expect(ev.outcome).toBe('lifted')
    expect(ev.marker_approved).toBe(ARMED_100)
    expect(env.calls.writes).toEqual([ev.marker_after])
  })

  it('no captured marker handed on: refused before the marker is read', async () => {
    for (const expected of [null, '', 'garbage', CLEAR]) {
      const env = world({ marker: SUSPENDED })
      await refused(env, { expected }, /no captured marker/)
      expect(env.calls.marker).toBe(0)
    }
  })

  it('the marker was cleared after it was captured: nothing to lift', async () => {
    await refused(world({ marker: CLEAR }), { expected: SUSPENDED }, /clear/)
  })

  it('the marker is absent after it was captured', async () => {
    await refused(world({ marker: null }), { expected: SUSPENDED }, /absent/)
  })

  it('the marker is unreadable', async () => {
    await refused(world({ marker: SUSPENDED, unreadableMarker: true }), undefined, /marker/)
  })

  it('the marker is not a marker value', async () => {
    await refused(world({ marker: 'whatever' }), { expected: SUSPENDED }, /not a marker/)
  })
})

describe('refused: a change during the lift (C-10.7, the re-read under the lock)', () => {
  it('the marker changes after it was judged: refused, and the new marker stands', async () => {
    const other = 'suspended:' + '3'.repeat(32) + ':10:' + SHA + ':readback'
    const env = world({
      marker: SUSPENDED,
      afterMarkerRead: (n, w) => {
        if (n === 1) w.marker = other // a recovery run suspends again while the lift checks C00
      },
    })
    const ev = await refused(env, undefined, /changed/, other)
    expect(ev.marker_before).toBe(SUSPENDED)
  })

  it('the marker changes between the re-read and the write: writeMarker still refuses', async () => {
    const other = 'suspended:' + '3'.repeat(32) + ':10:' + SHA + ':readback'
    const env = world({
      marker: SUSPENDED,
      afterMarkerRead: (n, w) => {
        if (n === 2) w.marker = other // the second marker read passes; the next one sees the change
      },
    })
    await refused(env, undefined, /changed/, other)
  })

  it('a write that cannot be read back is a failure, not a refusal, and says so', async () => {
    const env = world({ marker: SUSPENDED })
    env.store.write = async (next: string) => {
      env.calls.writes.push(next) // a lost update: the write says ok, a read still returns the old value
    }
    const ev = await run(env)
    expect(ev.outcome).toBe('failed')
    expect(ev.reason).toMatch(/read back/)
  })
})

describe('refused: C00 (C-10.7)', () => {
  it.each([404, 500, 503, 302])('/healthz answers %i', async (status) => {
    await refused(world({ marker: SUSPENDED, health: status }), undefined, /health/)
  })

  it('/healthz does not answer', async () => {
    await refused(world({ marker: SUSPENDED, health: 'throw' }), undefined, /health/)
  })

  it('unproven migration quiescence', async () => {
    await refused(world({ marker: SUSPENDED }), { facts: { ...goodFacts, quiescent: false } }, /quiescence/)
  })

  it.each([undefined, 'true', 1])('quiescence must be the boolean true, not %j', async (quiescent) => {
    await refused(world({ marker: SUSPENDED }), { facts: { ...goodFacts, quiescent } }, /quiescence/)
  })

  it('the container itself is not healthy', async () => {
    await refused(world({ marker: SUSPENDED }), { facts: { ...goodFacts, containerHealth: 'unhealthy' } }, /health/)
  })

  it.each([
    ['digest', 'latest'],
    ['digest', ''],
    ['revision', 'abc'],
    ['revision', ''],
  ])('no readable %s (%j)', async (field, value) => {
    await refused(world({ marker: SUSPENDED }), { facts: { ...goodFacts, [field]: value } }, new RegExp(field))
  })

  it('a bad run id is refused before GitHub or the marker is asked', async () => {
    const env = world({ marker: SUSPENDED })
    const ev = await run(env, { runId: 'x; rm -rf' })
    expect(ev.outcome).toBe('refused')
    expect(env.calls.approvals).toBe(0)
    expect(env.calls.writes).toEqual([])
  })
})

describe('two lifts serialize, and the second is refused (marker changed)', () => {
  it('the second sees the first one’s clear and refuses', async () => {
    const env = world({ marker: SUSPENDED })
    const first = await run(env)
    expect(first.outcome).toBe('lifted')
    const afterFirst = env.w.marker
    const second = await run(env)
    expect(second.outcome).toBe('refused')
    expect(second.reason).toMatch(/marker/)
    expect(env.calls.writes).toHaveLength(1)
    expect(env.w.marker).toBe(afterFirst)
  })
})

/* lift-marker (C00, before the approval wait): the marker Cheese approves is shown in the run summary and handed on to
   the lift job, which lifts that value and no other. */
describe('captureMarker: the marker the approval is for', () => {
  it('hands on an armed or suspended marker as it stands, and writes nothing', async () => {
    for (const marker of [SUSPENDED, ARMED]) {
      const env = world({ marker })
      expect(await captureMarker({ store: env.store })).toEqual({ marker })
      expect(env.calls.writes).toEqual([])
    }
  })

  it('refuses an absent, clear, invalid or unreadable marker: there is nothing to approve', async () => {
    expect((await captureMarker({ store: world({ marker: null }).store })).reason).toMatch(/absent/)
    expect((await captureMarker({ store: world({ marker: CLEAR }).store })).reason).toMatch(/clear/)
    expect((await captureMarker({ store: world({ marker: 'garbage' }).store })).reason).toMatch(/not a marker/)
    expect((await captureMarker({ store: world({ marker: SUSPENDED, unreadableMarker: true }).store })).reason).toMatch(
      /cannot be read/,
    )
  })
})

describe('the approvals read', () => {
  const base = { api: API, repo: REPO, runId: RUN_ID, token: TOKEN }

  it.each([
    ['repo', { repo: '../x?y' }, /repo/],
    ['run id', { runId: '12/approvals' }, /run id/],
    ['token', { token: '' }, /token/],
    ['API URL', { api: 'ftp://x' }, /API/],
    ['API URL', { api: '' }, /API/],
  ])('refuses a bad %s before any request', async (_n, over, reason) => {
    const env = world({ marker: SUSPENDED })
    await expect(readApprovals({ ...base, ...over, fetchImpl: env.fetchImpl })).rejects.toThrow(reason)
    expect(env.calls.approvals).toBe(0)
  })

  it('does not put the token in an error', async () => {
    const env = world({ marker: SUSPENDED, approvals: () => ({ status: 500, text: TOKEN }) })
    const err = await readApprovals({ ...base, fetchImpl: env.fetchImpl }).catch((e: Error) => e)
    expect(String((err as Error).message)).not.toContain(TOKEN)
  })
})

describe('approvalRefusal (pure)', () => {
  it('is null for the good approval and names the reason otherwise', () => {
    expect(approvalRefusal([approvalOf()], CHEESE)).toBeNull()
    expect(approvalRefusal([approvalOf({ state: 'rejected' })], CHEESE)).toMatch(/rejected/)
    expect(approvalRefusal([approvalOf({ user: { login: 'x' } })], CHEESE)).toMatch(/approver/)
    expect(approvalRefusal('nope', CHEESE)).toMatch(/unreadable/)
  })
})

describe('the dispatcher allowlist (C-10.7)', () => {
  it('parses a comma or space separated list', () => {
    expect(parseList('congvc-dev, congvc-bot-x99\ncheese')).toEqual(['congvc-dev', 'congvc-bot-x99', 'cheese'])
    expect(parseList(undefined)).toEqual([])
    expect(parseList('')).toEqual([])
  })

  it('admits a dispatcher on the list, whose own login also triggered the run', () => {
    expect(() =>
      admitDispatcher({ actor: 'congvc-dev', triggering: 'congvc-dev', allowed: 'congvc-dev,congvc-bot-x99' }),
    ).not.toThrow()
  })

  it.each([
    ['not on the list', 'mallory', 'mallory'],
    ['actor on the list but the rerun was triggered by another login', 'congvc-dev', 'mallory'],
    ['triggering login on the list but the actor is not', 'mallory', 'congvc-dev'],
    ['empty actor', '', ''],
  ])('refuses: %s', (_n, actor, triggering) => {
    expect(() => admitDispatcher({ actor, triggering, allowed: 'congvc-dev,congvc-bot-x99' })).toThrow(/dispatcher/)
  })

  it('refuses everyone when the list is unset or empty', () => {
    expect(() => admitDispatcher({ actor: 'congvc-dev', triggering: 'congvc-dev', allowed: '' })).toThrow(/dispatcher/)
    expect(() => admitDispatcher({ actor: 'congvc-dev', triggering: 'congvc-dev', allowed: undefined })).toThrow(
      /dispatcher/,
    )
  })

  it('matches whole logins, case-insensitively, never a prefix', () => {
    expect(() => admitDispatcher({ actor: 'congvc', triggering: 'congvc', allowed: 'congvc-dev' })).toThrow()
    expect(() =>
      admitDispatcher({ actor: 'CongVC-Dev', triggering: 'CONGVC-DEV', allowed: 'congvc-dev' }),
    ).not.toThrow()
  })
})

describe('time in ICT', () => {
  it('writes UTC+7 with the ICT suffix', () => {
    expect(ictTime(new Date('2026-11-20T17:30:05Z'))).toBe('2026-11-21 00:30:05 ICT')
  })
})

describe('the CLI', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'lift-'))

  it('refuses when the inputs are missing, writes lift-evidence.json, exits 1', async () => {
    const { spawnSync } = await import('node:child_process')
    const d = dir()
    try {
      const r = spawnSync('node', [join(process.cwd(), 'scripts/deploy-lift.mjs'), 'lift'], {
        cwd: d,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', GITHUB_STEP_SUMMARY: join(d, 'summary.md') },
      })
      expect(r.status).toBe(1)
      const ev = JSON.parse(readFileSync(join(d, 'lift-evidence.json'), 'utf8'))
      expect(ev.outcome).toBe('refused')
      expect(readFileSync(join(d, 'summary.md'), 'utf8')).toContain('refused')
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('admit exits 1 for a login that is not allowlisted', async () => {
    const { spawnSync } = await import('node:child_process')
    const r = spawnSync('node', [join(process.cwd(), 'scripts/deploy-lift.mjs'), 'admit'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', ACTOR: 'mallory', TRIGGER: 'mallory', DISPATCHERS: 'congvc-dev' },
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/dispatcher/)
  })

  it('admit exits 0 for an allowlisted login', async () => {
    const { spawnSync } = await import('node:child_process')
    const r = spawnSync('node', [join(process.cwd(), 'scripts/deploy-lift.mjs'), 'admit'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', ACTOR: 'congvc-dev', TRIGGER: 'congvc-dev', DISPATCHERS: 'congvc-dev' },
    })
    expect(r.status).toBe(0)
  })
})

/* The real script, as the workflow runs it, against one local HTTP server standing in for the GitHub API and the app,
   and a real marker file: `approve` as lift-admit runs it, then `lift` as c00.sh runs it. */
describe('the CLI end to end (a real process, real HTTP)', () => {
  async function cli(
    command: 'approve' | 'capture' | 'lift',
    over: { approvals?: unknown; marker?: string; health?: number; approver?: string; expected?: string },
  ) {
    const markerDir = mkdtempSync(join(tmpdir(), 'lift-marker-'))
    const markerPath = join(markerDir, 'deploy-marker')
    writeFileSync(markerPath, `${over.marker ?? SUSPENDED}\n`)
    const seen: string[] = []
    const server = createServer((req, res) => {
      const url = req.url ?? ''
      seen.push(`${req.method} ${url}`)
      req.resume()
      req.on('end', () => {
        const send = (status: number, json: unknown) => {
          res.writeHead(status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(json))
        }
        if (url === `/repos/${REPO}/actions/runs/${RUN_ID}/approvals`) {
          if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, {})
          return send(200, over.approvals ?? [approvalOf()])
        }
        if (url === '/healthz') return send(over.health ?? 200, { ok: true })
        send(404, {})
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as { port: number }).port
    const base = `http://127.0.0.1:${port}`
    const d = mkdtempSync(join(tmpdir(), 'lift-e2e-'))
    const read = (f: string) => {
      try {
        return readFileSync(join(d, f), 'utf8')
      } catch {
        return ''
      }
    }
    try {
      const env: Record<string, string> =
        command === 'approve'
          ? { GITHUB_API_URL: base, REPO, RUN_ID, APPROVER: CHEESE, APPROVALS_TOKEN: TOKEN }
          : command === 'capture'
            ? { C00_MARKER_FILE: markerPath }
            : {
                C00_MARKER_FILE: markerPath,
                REPO,
                RUN_ID,
                LIFTER: 'congvc-dev',
                APPROVER: over.approver ?? CHEESE,
                EXPECTED_MARKER: over.expected ?? over.marker ?? SUSPENDED,
                HEALTHZ_URL: `${base}/healthz`,
                LIFT_QUIESCENT: 'true',
                LIFT_DIGEST: DIGEST,
                LIFT_REVISION: SHA,
                LIFT_CONTAINER_HEALTH: 'healthy',
              }
      const child = spawn('node', [join(process.cwd(), 'scripts/deploy-lift.mjs'), command], {
        cwd: d,
        env: {
          PATH: process.env.PATH ?? '',
          GITHUB_STEP_SUMMARY: join(d, 'summary.md'),
          GITHUB_OUTPUT: join(d, 'output'),
          ...env,
        },
      })
      let out = ''
      child.stdout.on('data', (c) => (out += c))
      child.stderr.on('data', (c) => (out += c))
      const code = await new Promise<number | null>((r) => child.on('close', r))
      const evidence = read('lift-evidence.json')
      return {
        code,
        out,
        marker: readFileSync(markerPath, 'utf8').trim(),
        seen,
        output: read('output'),
        evidence: evidence ? JSON.parse(evidence) : null,
        summary: read('summary.md'),
      }
    } finally {
      server.close()
      rmSync(d, { recursive: true, force: true })
      rmSync(markerDir, { recursive: true, force: true })
    }
  }

  it('approve: exit 0, one read of this run’s approvals, the approver login in $GITHUB_OUTPUT, no token anywhere', async () => {
    const r = await cli('approve', {})
    expect(r.code, r.out).toBe(0)
    expect(r.seen).toEqual([`GET /repos/${REPO}/actions/runs/${RUN_ID}/approvals`])
    expect(r.output).toBe(`approver=${CHEESE}\n`)
    expect(r.summary).toContain(`approved in doop-lift by ${CHEESE}`)
    expect(r.out + r.summary + r.output).not.toContain(TOKEN)
  })

  it('approve: a rejection exits 1, hands on no approver and says why', async () => {
    const r = await cli('approve', { approvals: [approvalOf({ state: 'rejected' })] })
    expect(r.code).toBe(1)
    expect(r.output).toBe('')
    expect(r.out).toMatch(/rejected/)
  })

  it('approve: no approval (an environment without a required reviewer) exits 1', async () => {
    const r = await cli('approve', { approvals: [] })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/no approval of environment doop-lift/)
  })

  it('capture: exit 0, the standing marker in $GITHUB_OUTPUT and the summary, the file untouched, no HTTP', async () => {
    const r = await cli('capture', {})
    expect(r.code, r.out).toBe(0)
    expect(r.output).toBe(`marker=${SUSPENDED}\n`)
    expect(r.summary).toContain(SUSPENDED)
    expect(r.marker).toBe(SUSPENDED)
    expect(r.seen).toEqual([])
  })

  it('capture: a clear marker exits 1 and hands on nothing', async () => {
    const r = await cli('capture', { marker: CLEAR })
    expect(r.code).toBe(1)
    expect(r.output).toBe('')
    expect(r.out).toMatch(/clear/)
  })

  it('lift refused (the marker is not the captured one): exit 1, the marker is untouched', async () => {
    const r = await cli('lift', { expected: ARMED })
    expect(r.code).toBe(1)
    expect(r.marker).toBe(SUSPENDED)
    expect(r.evidence).toMatchObject({ outcome: 'refused', marker_approved: ARMED, marker_before: SUSPENDED })
  })

  it('lift accepted: exit 0, the marker is a new clear, lift-evidence.json and the run summary say who, what and when', async () => {
    const r = await cli('lift', {})
    expect(r.code, r.out).toBe(0)
    expect(r.marker).toMatch(new RegExp(`^clear:[0-9a-f]{32}:${RUN_ID}$`))
    expect(r.evidence).toMatchObject({
      outcome: 'lifted',
      lifter: 'congvc-dev',
      approver: CHEESE,
      approval_environment: 'doop-lift',
      digest: DIGEST,
      revision: SHA,
      marker_approved: SUSPENDED,
      marker_before: SUSPENDED,
      marker_after: r.marker,
      health: { status: 200 },
    })
    expect(r.evidence.started_ict).toMatch(/ ICT$/)
    expect(r.evidence.finished_ict).toMatch(/ ICT$/)
    for (const word of ['congvc-dev', 'doop-lift', DIGEST, SHA, 'ICT']) expect(r.summary).toContain(word)
  })

  it('lift accepted: no GitHub call at all from C00, only the health check', async () => {
    const r = await cli('lift', {})
    expect(r.code, r.out).toBe(0)
    expect(r.seen).toEqual(['GET /healthz'])
  })

  it('lift refused (no approver handed on): exit 1, the marker is untouched, the evidence says why', async () => {
    const r = await cli('lift', { approver: '' })
    expect(r.code).toBe(1)
    expect(r.marker).toBe(SUSPENDED)
    expect(r.evidence).toMatchObject({ outcome: 'refused', marker_before: null, marker_after: null })
    expect(r.evidence.reason).toMatch(/no approval/)
  })

  it('lift refused (/healthz 503): exit 1, the marker is untouched', async () => {
    const r = await cli('lift', { health: 503 })
    expect(r.code).toBe(1)
    expect(r.marker).toBe(SUSPENDED)
    expect(r.evidence.reason).toMatch(/health/)
  })
})
