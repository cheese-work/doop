import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
// @ts-expect-error plain .mjs without types
import * as watch from '../scripts/cd-watch.mjs'
// @ts-expect-error plain .mjs without types
import { buildEvidence } from '../scripts/deploy-evidence.mjs'
// @ts-expect-error plain .mjs without types
import { decideRun, onlyLiveObservationPending } from '../scripts/deploy-gate.mjs'

/* CHE-5550 (train S7, plan CHE-5474 C-7): the two watchers' decisions as pure functions. The CLI and the
   workflows only feed them facts read from GitHub and from C00's /healthz. */
const {
  lastSlot,
  freshness,
  liveVerdict,
  lastDeployed,
  deployJobsAllSkipped,
  deploymentRecord,
  ghPostArgs,
  recordDeployment,
  c00Host,
  quietSlotProof,
  confirmedSinceSlot,
  liveEvidence,
  liveObservationError,
  diagnose,
  slotCandidate,
} = watch as {
  c00Host: (env: Record<string, string | undefined>) => string
  confirmedSinceSlot: (f: { evidences: Array<Record<string, unknown> | null>; slotMs: number; sha: string }) => {
    delivered: boolean
    reason: string
  }
  quietSlotProof: (f: {
    evidence: Record<string, unknown> | null
    slotMs: number
    sha: string
    run?: { id: number; attempt: number } | null
    slotSkip?: string | null
  }) => {
    delivered: boolean
    reason: string
  }
  liveEvidence: (f: {
    body: Record<string, unknown> | null
    observedMs: number
    runId?: string
    runAttempt?: string
  }) => Record<string, unknown>
  liveObservationError: (observation: Record<string, unknown> | null, now: number) => string | null
  slotCandidate: (
    runs: Record<string, unknown>[],
    slotMs: number,
    deployedSha?: string | null,
  ) => { sha: string; runId: number; createdMs: number } | null
  diagnose: (f: Record<string, unknown>) => { step: string; reason: string; owner: string } | null
  lastSlot: (nowMs: number) => number
  deployJobsAllSkipped: (jobs: { name: string; conclusion: string | null }[] | undefined) => boolean
  freshness: (f: Record<string, unknown>) => {
    action: string
    alarm: boolean
    reason: string
    rerunD1: boolean
    diagnosis?: { step: string; reason: string; owner: string } | null
  }
  liveVerdict: (f: Record<string, unknown>) => Promise<{ ok: boolean; reason: string }>
  lastDeployed: (h: {
    recorded: { sha: string; runId: number | null; confirmedAt: number } | null
    listRuns: (page: number) => Promise<Record<string, unknown>[]>
    read: (id: number) => Promise<Record<string, unknown> | null>
    deploySkipped?: (id: number) => Promise<boolean>
    maxScan?: number
    nowMs?: number
  }) => Promise<{ state: string; sha?: string; reason?: string }>
  deploymentRecord: (
    evidence: Record<string, unknown>,
  ) => { ref: string; environment: string; confirmedAt: string | null } | null
  ghPostArgs: (repo: string, route: string, fields: Record<string, string | boolean>) => string[]
  recordDeployment: (h: {
    repo: string
    evidence: Record<string, unknown>
    runId: string
    gh: (args: string[], input?: string) => string
    recordedSha: () => { sha: string; runId: number | null; confirmedAt?: number } | null
  }) => string
}

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)
const known = (sha: string) => ({ state: 'known', sha })
const NONE = { state: 'none' }
const UNKNOWN = { state: 'unknown', reason: 'the history is unreadable' }
const MIN = 60_000
// 14:17 ICT on 20 Nov 2026 = 07:17 UTC
const SLOT = Date.UTC(2026, 10, 20, 7, 17)
const base = {
  trainOn: true,
  candidate: { sha: B },
  deployed: known(A),
  d2RunsSinceSlot: 0,
  head: { conclusion: 'success', attempt: 1 },
}

describe('lastSlot: the 06:17, 14:17 and 22:17 ICT slots (cron 17 23,7,15 * * *)', () => {
  it('is the newest slot at or before now', () => {
    expect(lastSlot(SLOT)).toBe(SLOT)
    expect(lastSlot(SLOT + 59 * MIN)).toBe(SLOT)
    expect(lastSlot(SLOT - 1)).toBe(Date.UTC(2026, 10, 19, 23, 17))
    expect(lastSlot(Date.UTC(2026, 10, 20, 15, 16))).toBe(SLOT)
    expect(lastSlot(Date.UTC(2026, 10, 20, 15, 17))).toBe(Date.UTC(2026, 10, 20, 15, 17))
  })
})

describe('freshness (C-7.1)', () => {
  it('does nothing before the slot is 45 min old', () => {
    expect(freshness({ ...base, nowMs: SLOT + 44 * MIN }).action).toBe('none')
  })

  it('sends one schedule_backup dispatch when 45 min old, a candidate is ahead and no D2 run exists since the slot', () => {
    const out = freshness({ ...base, nowMs: SLOT + 45 * MIN })
    expect(out.action).toBe('dispatch')
  })

  it('sends no second dispatch once a D2 run exists since the slot', () => {
    expect(freshness({ ...base, nowMs: SLOT + 60 * MIN, d2RunsSinceSlot: 1 }).action).toBe('none')
  })

  it('does nothing when the candidate is the last successful D2 SHA and fresh live evidence delivered the slot', () => {
    const quiet = { delivered: true, reason: 'live healthy' }
    expect(freshness({ ...base, nowMs: SLOT + 60 * MIN, deployed: known(B) }).action).toBe('none')
    expect(freshness({ ...base, nowMs: SLOT + 100 * MIN, deployed: known(B), quiet }).action).toBe('none')
  })

  // CHE-10557: a candidate whose D1 build finished after the last slot was never due at that slot. The next slot takes it.
  it('does not alarm for a candidate whose D1 build finished after the last slot', () => {
    const late = { sha: B, readyMs: SLOT + 100 * MIN }
    for (const min of [45, 90, 155, 423]) {
      for (const d2RunsSinceSlot of [0, 2]) {
        const out = freshness({ ...base, candidate: late, nowMs: SLOT + min * MIN, d2RunsSinceSlot })
        expect(out).toMatchObject({ action: 'none', alarm: false })
      }
    }
  })

  it('still alarms for a candidate that was ready before the slot', () => {
    const early = { sha: B, readyMs: SLOT - 10 * MIN }
    expect(freshness({ ...base, candidate: early, nowMs: SLOT + 100 * MIN, d2RunsSinceSlot: 1 })).toMatchObject({
      action: 'alarm',
      alarm: true,
    })
  })

  it('treats "no successful D2 yet" as behind', () => {
    expect(freshness({ ...base, nowMs: SLOT + 50 * MIN, deployed: NONE }).action).toBe('dispatch')
  })

  it('alarms at once, not after 45 min, when a candidate exists and the last successful D2 is unknown', () => {
    const out = freshness({ ...base, nowMs: SLOT + 5 * MIN, deployed: UNKNOWN })
    expect(out.action).toBe('alarm')
    expect(out.reason).toMatch(/unknown/)
    expect(out.reason).toContain('the history is unreadable')
  })

  it('does not alarm on an unknown history while no candidate is due', () => {
    expect(freshness({ ...base, nowMs: SLOT + 5 * MIN, deployed: UNKNOWN, candidate: null }).action).toBe('none')
  })

  it('does nothing without a qualified candidate', () => {
    expect(freshness({ ...base, nowMs: SLOT + 100 * MIN, candidate: null }).action).toBe('none')
  })

  it('alarms at 90 min while a candidate is still ahead and a D2 run exists since the slot (skipped, suspended, forward-only)', () => {
    expect(freshness({ ...base, nowMs: SLOT + 90 * MIN, d2RunsSinceSlot: 2 })).toMatchObject({ action: 'alarm' })
    expect(freshness({ ...base, nowMs: SLOT + 155 * MIN, d2RunsSinceSlot: 1 })).toMatchObject({ action: 'alarm' })
    expect(freshness({ ...base, nowMs: SLOT + 89 * MIN, d2RunsSinceSlot: 2 }).action).toBe('none')
  })

  // CHE-10498: the 27 Nov 2026 slot was missed and the watch only started 155 min later: it alarmed every 15 min and never
  // dispatched, so C00 waited 8 h for the next slot.
  it('at 90 min or later with a candidate ahead and no D2 run since the slot: dispatches once AND alarms', () => {
    const out = freshness({ ...base, nowMs: SLOT + 155 * MIN, d2RunsSinceSlot: 0 })
    expect(out.action).toBe('dispatch')
    expect(out.alarm).toBe(true)
    expect(out.reason).toContain('155 min after the slot')
    expect(out.reason).toContain(B.slice(0, 7))
    expect(out.reason).toContain(A.slice(0, 7))
    expect(freshness({ ...base, nowMs: SLOT + 90 * MIN, d2RunsSinceSlot: 0 })).toMatchObject({
      action: 'dispatch',
      alarm: true,
    })
  })

  // CHE-10558: a merge at 21:14 UTC, after the 15:17 slot's D2 had run, alarmed every 15 min until the 23:17 slot.
  it('does not alarm on a candidate built after the slot once that slot has a D2 run', () => {
    const late = {
      ...base,
      nowMs: SLOT + 408 * MIN,
      d2RunsSinceSlot: 1,
      candidate: { sha: B, readyMs: SLOT + 360 * MIN },
    }
    expect(freshness(late).action).toBe('none')
    expect(freshness({ ...late, candidate: { sha: B, readyMs: SLOT - MIN } })).toMatchObject({ action: 'alarm' })
  })

  it('at 155 min with a D2 run since the slot: alarm only, no second dispatch', () => {
    const out = freshness({ ...base, nowMs: SLOT + 155 * MIN, d2RunsSinceSlot: 1 })
    expect(out.action).toBe('alarm')
    expect(out.alarm).toBe(true)
  })

  it('an on-time dispatch (45 to 89 min) does not alarm', () => {
    expect(freshness({ ...base, nowMs: SLOT + 60 * MIN }).alarm).toBe(false)
  })

  it('names the candidate and the deployed SHA in the alarm reason', () => {
    const out = freshness({ ...base, nowMs: SLOT + 95 * MIN })
    expect(out.reason).toContain(B.slice(0, 7))
    expect(out.reason).toContain(A.slice(0, 7))
  })

  it('is a clean no-op while the switch is not on', () => {
    for (const trainOn of [false]) {
      const out = freshness({ ...base, trainOn, nowMs: SLOT + 100 * MIN })
      expect(out.action).toBe('none')
      expect(out.rerunD1).toBe(false)
      expect(out.reason).toMatch(/DOOP_DEPLOY_TRAIN/)
    }
  })

  it('reruns a failed D1 build once, and not a second time', () => {
    const failed = { conclusion: 'failure', attempt: 1 }
    expect(freshness({ ...base, nowMs: SLOT + 10 * MIN, head: failed }).rerunD1).toBe(true)
    expect(freshness({ ...base, nowMs: SLOT + 10 * MIN, head: { conclusion: 'failure', attempt: 2 } }).rerunD1).toBe(
      false,
    )
    expect(freshness({ ...base, nowMs: SLOT + 10 * MIN, head: { conclusion: 'success', attempt: 1 } }).rerunD1).toBe(
      false,
    )
    expect(freshness({ ...base, nowMs: SLOT + 10 * MIN, head: { conclusion: null, attempt: 1 } }).rerunD1).toBe(false)
  })
})

describe('liveVerdict (C-7.2)', () => {
  const ancestors = (pairs: [string, string][]) => async (a: string, b: string) =>
    pairs.some(([x, y]) => x === a && y === b)

  it('passes when the live revision is the last successful D2 SHA', async () => {
    expect(
      await liveVerdict({ body: { ok: true, revision: A }, deployed: known(A), isAncestor: ancestors([]) }),
    ).toMatchObject({
      ok: true,
    })
  })

  it('passes when live is ahead of the last successful D2 SHA (a deploy that has not written its evidence yet)', async () => {
    const out = await liveVerdict({
      body: { ok: true, revision: B },
      deployed: known(A),
      isAncestor: ancestors([[A, B]]),
    })
    expect(out.ok).toBe(true)
  })

  it('fails when the live revision is behind the last successful D2 SHA', async () => {
    const out = await liveVerdict({
      body: { ok: true, revision: A },
      deployed: known(B),
      isAncestor: ancestors([[A, B]]),
    })
    expect(out.ok).toBe(false)
    expect(out.reason).toContain(A.slice(0, 7))
    expect(out.reason).toContain(B.slice(0, 7))
  })

  it('fails closed on a diverged revision', async () => {
    const out = await liveVerdict({ body: { ok: true, revision: C }, deployed: known(B), isAncestor: ancestors([]) })
    expect(out.ok).toBe(false)
  })

  it('fails closed when /healthz gives no usable revision', async () => {
    for (const body of [
      null,
      {},
      { ok: true },
      { ok: true, revision: 'unknown' },
      { ok: true, revision: A.toUpperCase() },
    ]) {
      const out = await liveVerdict({ body, deployed: known(A), isAncestor: ancestors([]) })
      expect(out.ok, JSON.stringify(body)).toBe(false)
    }
  })

  it('fails when /healthz says not ok', async () => {
    expect(
      (await liveVerdict({ body: { ok: false, revision: A }, deployed: known(A), isAncestor: ancestors([]) })).ok,
    ).toBe(false)
  })

  it('has nothing to compare with before any proven successful D2, but still needs a healthy answer', async () => {
    const out = await liveVerdict({ body: { ok: true, revision: A }, deployed: NONE, isAncestor: ancestors([]) })
    expect(out).toMatchObject({ ok: true })
    expect(out.reason).toMatch(/no successful D2/)
    for (const body of [null, { ok: false, revision: A }, { ok: true, revision: 'unknown' }, { ok: true }]) {
      expect((await liveVerdict({ body, deployed: NONE, isAncestor: ancestors([]) })).ok, JSON.stringify(body)).toBe(
        false,
      )
    }
  })

  it('fails visibly when the last successful D2 is unknown, even if /healthz is fine', async () => {
    const out = await liveVerdict({ body: { ok: true, revision: A }, deployed: UNKNOWN, isAncestor: ancestors([]) })
    expect(out.ok).toBe(false)
    expect(out.reason).toMatch(/unknown/)
  })
})

describe('lastDeployed: the last successful D2 SHA, ordered by confirmation time, from a durable record first', () => {
  type Ev = { outcome: string; candidate_sha: string; times?: { confirmed: { utc: string } } } | null
  type Run = { id: number; conclusion: string; status: string; created_at: string; updated_at: string }
  // The record A was confirmed at RT by run 50. A run's id orders its creation here: run N is created (N - 50) h after RT.
  const RT = Date.UTC(2026, 10, 20, 7, 30)
  const H = 60 * MIN
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const run = (id: number, o: Partial<Run> & { updatedAfterRT?: number } = {}): Run => {
    const created = RT + (id - 50) * H
    return {
      id,
      conclusion: 'success',
      status: 'completed',
      created_at: iso(created),
      updated_at: iso(o.updatedAfterRT === undefined ? created + 20 * MIN : RT + o.updatedAfterRT),
      ...o,
    }
  }
  const skip = (id: number) => run(id)
  const failed = (id: number) => run(id, { conclusion: 'failure' })
  const pages =
    (all: Run[], size = 100) =>
    async (page: number) =>
      all.slice((page - 1) * size, page * size)
  const reader = (evidence: Record<number, Ev>) => async (id: number) => evidence[id] ?? null
  const confirmed = (sha: string, atMs: number): Ev => ({
    outcome: 'confirmed',
    candidate_sha: sha,
    times: { confirmed: { utc: iso(atMs) } },
  })
  // run N confirmed 10 min after its creation
  const conf = (id: number, sha: string) => confirmed(sha, RT + (id - 50) * H + 10 * MIN)
  const rec = (sha: string, runId: number | null = 50, confirmedAt: number = RT) => ({ sha, runId, confirmedAt })

  it('is the deployment record when no run is newer than it, without reading a single artifact', async () => {
    const out = await lastDeployed({
      recorded: rec(A),
      listRuns: pages([skip(50), skip(49)]),
      read: async () => {
        throw new Error('must not read evidence')
      },
    })
    expect(out).toMatchObject({ state: 'known', sha: A, source: 'deployment record' })
  })

  it('is the record when the runs after it deployed nothing, and reads neither the record run nor a run that ended before it', async () => {
    const read = reader({
      52: { outcome: 'not_deployed', candidate_sha: C },
      51: { outcome: 'failed', candidate_sha: B },
    })
    const seen: number[] = []
    const out = await lastDeployed({
      recorded: rec(A),
      listRuns: pages([skip(52), failed(51), skip(50), skip(49)]),
      read: async (id) => (seen.push(id), read(id)),
    })
    expect(out).toMatchObject({ state: 'known', sha: A })
    expect(seen).toEqual([52, 51])
  })

  it('is unknown, not the older record, when a newer run confirmed a deploy that has no record (record A, confirmed B, record of B failed)', async () => {
    const out = await lastDeployed({
      recorded: rec(A),
      listRuns: pages([failed(52), skip(50)]),
      read: reader({ 52: conf(52, B) }),
    })
    expect(out.state).toBe('unknown')
    expect(out.reason).toContain('52')
    expect(out.reason).toContain('bbbbbbb')
    expect(out.reason).toContain('no deployment record')
  })

  // CHE-8873, review of 8933e0df: run ID does not order deployments. Run 40 was created before run 52, queued behind
  // it, and confirmed B after run 52 recorded A; its evidence upload failed, so there is no record and no evidence.
  it('is unknown when an OLDER run, by ID, was still active after the record and left no evidence (confirm B after record A, upload failed)', async () => {
    const out = await lastDeployed({
      recorded: rec(A, 52, RT),
      listRuns: pages([run(52), run(40, { conclusion: 'failure', updatedAfterRT: 30 * MIN })]),
      read: reader({ 52: conf(52, A) }),
    })
    expect(out.state).toBe('unknown')
    expect(out.reason).toContain('40')
    expect(out.reason).toContain('no evidence')
  })

  it('fails the live watcher on that sequence: the older run confirmed B, no record or evidence of B, live is A', async () => {
    const deployed = await lastDeployed({
      recorded: rec(A, 52, RT),
      listRuns: pages([run(52), run(40, { conclusion: 'failure', updatedAfterRT: 30 * MIN })]),
      read: reader({}),
    })
    const out = await liveVerdict({ body: { ok: true, revision: A }, deployed, isAncestor: async () => false })
    expect(out.ok).toBe(false)
    expect(out.reason).toContain('unknown')
  })

  it('is unknown when an older run, by ID, has evidence confirming a different SHA after the record', async () => {
    const out = await lastDeployed({
      recorded: rec(A, 52, RT),
      listRuns: pages([run(52), run(40, { updatedAfterRT: 30 * MIN })]),
      read: reader({ 40: confirmed(B, RT + 20 * MIN) }),
    })
    expect(out.state).toBe('unknown')
    expect(out.reason).toContain('40')
  })

  it('keeps the record when an older run, rerun after it, confirmed a different SHA BEFORE it', async () => {
    const out = await lastDeployed({
      recorded: rec(A, 52, RT),
      listRuns: pages([run(52), run(40, { updatedAfterRT: 30 * MIN })]),
      read: reader({ 40: confirmed(B, RT - 3 * H) }),
    })
    expect(out).toMatchObject({ state: 'known', sha: A })
  })

  it('does not read a run that ended before the record was confirmed, whatever its ID', async () => {
    const out = await lastDeployed({
      recorded: rec(A, 52, RT),
      listRuns: pages([run(52), run(40)]),
      read: async () => {
        throw new Error('must not read evidence')
      },
    })
    expect(out).toMatchObject({ state: 'known', sha: A })
  })

  it('is unknown when a newer green run has expired or unreadable evidence: it could have been that deploy', async () => {
    const out = await lastDeployed({ recorded: rec(A), listRuns: pages([skip(51), skip(50)]), read: reader({}) })
    expect(out.state).toBe('unknown')
    expect(out.reason).toContain('51')
  })

  it('is unknown when a newer confirmed run has no usable SHA or no confirmation time', async () => {
    const bad = (e: Ev) => lastDeployed({ recorded: rec(A), listRuns: pages([skip(51)]), read: reader({ 51: e }) })
    expect((await bad({ outcome: 'confirmed', candidate_sha: 'nope', times: conf(51, B)?.times })).state).toBe(
      'unknown',
    )
    expect((await bad({ outcome: 'confirmed', candidate_sha: B })).state).toBe('unknown')
  })

  it('is unknown when a newer failed run left no evidence: it could have confirmed a deploy before its evidence upload failed', async () => {
    const out = await lastDeployed({ recorded: rec(A), listRuns: pages([failed(51), skip(50)]), read: reader({}) })
    expect(out.state).toBe('unknown')
    expect(out.reason).toContain('51')
    expect(out.reason).toContain('no evidence')
  })

  it('is unknown when a newer cancelled run left no evidence', async () => {
    const out = await lastDeployed({
      recorded: rec(A),
      listRuns: pages([run(51, { conclusion: 'cancelled' }), skip(50)]),
      read: reader({}),
    })
    expect(out.state).toBe('unknown')
  })

  // CHE-9479: a run whose `deploy` job was skipped never touched C00, so it cannot have confirmed anything. It writes no
  // evidence when the run predates the evidence job, or the job did not run. That is a skip, not an unreadable history.
  describe('a clean skip that left no evidence (CHE-9479)', () => {
    const skipped = (ids: number[]) => async (id: number) => ids.includes(id)

    it('is read as skipped: the record stays the answer', async () => {
      const out = await lastDeployed({
        recorded: rec(A),
        listRuns: pages([skip(51), skip(50)]),
        read: reader({}),
        deploySkipped: skipped([51]),
      })
      expect(out).toMatchObject({ state: 'known', sha: A })
    })

    it('is read as skipped with no record: none, not unknown, so a candidate is dispatched', async () => {
      const out = await lastDeployed({
        recorded: null,
        listRuns: pages([skip(2), skip(1)]),
        read: reader({}),
        deploySkipped: skipped([1, 2]),
      })
      expect(out).toEqual({ state: 'none' })
      const f = freshness({ ...base, deployed: out, nowMs: SLOT + 50 * MIN })
      expect(f.action).toBe('dispatch')
    })

    it('still finds a deploy confirmed behind skipped runs that left no evidence', async () => {
      const out = await lastDeployed({
        recorded: null,
        listRuns: pages([skip(3), skip(2), skip(1)]),
        read: reader({ 1: conf(1, A) }),
        deploySkipped: skipped([3, 2]),
      })
      expect(out).toMatchObject({ state: 'known', sha: A })
    })

    it('is still unknown when the deploy job ran (a deploy could have confirmed before the upload failed)', async () => {
      const out = await lastDeployed({
        recorded: rec(A),
        listRuns: pages([failed(51), skip(50)]),
        read: reader({}),
        deploySkipped: skipped([]),
      })
      expect(out.state).toBe('unknown')
      expect(out.reason).toContain('51')
    })

    // Review P1: a deploy may confirm in attempt 1, lose its evidence and record, then a full rerun skips `deploy`.
    it('reads the deploy jobs of every attempt, not only the newest', () => {
      const job = (conclusion: string | null) => ({ name: 'deploy', conclusion })
      expect(deployJobsAllSkipped([job('skipped')])).toBe(true)
      expect(deployJobsAllSkipped([job('skipped'), job('skipped')])).toBe(true)
      // deployed first attempt, skipped later attempt
      expect(deployJobsAllSkipped([job('success'), job('skipped')])).toBe(false)
      expect(deployJobsAllSkipped([job('failure'), job('skipped')])).toBe(false)
      expect(deployJobsAllSkipped([job('cancelled'), job('skipped')])).toBe(false)
      expect(deployJobsAllSkipped([job(null), job('skipped')])).toBe(false)
      // no deploy job at all is no proof
      expect(deployJobsAllSkipped([])).toBe(false)
      expect(deployJobsAllSkipped([{ name: 'resolve', conclusion: 'success' }])).toBe(false)
      expect(deployJobsAllSkipped(undefined)).toBe(false)
    })

    it('stays unknown when a deployed first attempt is followed by a skipped rerun with no evidence', async () => {
      const out = await lastDeployed({
        recorded: rec(A),
        listRuns: pages([skip(51), skip(50)]),
        read: reader({}),
        deploySkipped: async () =>
          deployJobsAllSkipped([
            { name: 'deploy', conclusion: 'success' },
            { name: 'deploy', conclusion: 'skipped' },
          ]),
      })
      expect(out.state).toBe('unknown')
      expect(out.reason).toContain('51')
    })

    it('is still unknown without a way to read the jobs', async () => {
      const out = await lastDeployed({ recorded: rec(A), listRuns: pages([skip(51)]), read: reader({}) })
      expect(out.state).toBe('unknown')
    })

    it('does not trust the job check when the run left evidence: evidence wins', async () => {
      const out = await lastDeployed({
        recorded: rec(A),
        listRuns: pages([skip(51)]),
        read: reader({ 51: conf(51, B) }),
        deploySkipped: skipped([51]),
      })
      expect(out.state).toBe('unknown')
      expect(out.reason).toContain('record')
    })
  })

  it('fails the live watcher on confirm B, evidence upload failed, record A, live A', async () => {
    const deployed = await lastDeployed({ recorded: rec(A), listRuns: pages([failed(52), skip(50)]), read: reader({}) })
    const out = await liveVerdict({ body: { ok: true, revision: A }, deployed, isAncestor: async () => false })
    expect(out.ok).toBe(false)
    expect(out.reason).toContain('unknown')
  })

  it('is pending while a young D2 run is unfinished, and unknown once it is stuck', async () => {
    const live = run(52, { status: 'in_progress', conclusion: null as unknown as string })
    const young = Date.parse(live.created_at) + H
    const out = await lastDeployed({ recorded: rec(A), listRuns: pages([live]), read: reader({}), nowMs: young })
    expect(out).toMatchObject({ state: 'pending' })
    const stuck = await lastDeployed({
      recorded: rec(A),
      listRuns: pages([live]),
      read: reader({}),
      nowMs: Date.parse(live.created_at) + 4 * H,
    })
    expect(stuck.state).toBe('unknown')
    expect(stuck.reason).toContain('52')
  })

  it('stops at a run created more than 30 days before the record: it cannot be active after it', async () => {
    const old = { ...run(2), created_at: iso(RT - 31 * 24 * H), updated_at: iso(RT + 5 * MIN) }
    const out = await lastDeployed({ recorded: rec(A), listRuns: pages([skip(50), old]), read: reader({}) })
    expect(out).toMatchObject({ state: 'known', sha: A })
  })

  it('is unknown when the scan limit is hit before the record run is reached', async () => {
    const runs = Array.from({ length: 12 }, (_, i) => skip(100 - i))
    const evidence: Record<number, Ev> = {}
    for (const r of runs) evidence[r.id] = { outcome: 'not_deployed', candidate_sha: C }
    const out = await lastDeployed({
      recorded: rec(A, 10),
      listRuns: pages(runs, 5),
      read: reader(evidence),
      maxScan: 10,
    })
    expect(out.state).toBe('unknown')
  })

  it('fails the live watcher when the record is older than a confirmed deploy and live is still the record', async () => {
    const deployed = await lastDeployed({
      recorded: rec(A),
      listRuns: pages([failed(52), skip(50)]),
      read: reader({ 52: conf(52, B) }),
    })
    const out = await liveVerdict({ body: { ok: true, revision: A }, deployed, isAncestor: async () => false })
    expect(out.ok).toBe(false)
    expect(out.reason).toContain('unknown')
  })

  it('finds a confirmed deployment behind 30+ skipped runs, which a 30-run window missed', async () => {
    const runs = Array.from({ length: 45 }, (_, i) => skip(100 - i)) // 100..56 newest first
    const evidence: Record<number, Ev> = {}
    for (const r of runs) evidence[r.id] = { outcome: 'not_deployed', candidate_sha: C }
    evidence[56] = conf(56, A)
    const out = await lastDeployed({ recorded: null, listRuns: pages(runs, 10), read: reader(evidence) })
    expect(out).toMatchObject({ state: 'known', sha: A })
  })

  it('with no record, takes the latest CONFIRMATION, not the newest-created run', async () => {
    // run 3 was created later but confirmed B before run 2 confirmed A
    const runs = [skip(3), run(2, { updatedAfterRT: -47 * H + 60 * MIN }), skip(1)]
    const evidence: Record<number, Ev> = {
      3: confirmed(B, RT - 47 * H + 10 * MIN),
      2: confirmed(A, RT - 47 * H + 40 * MIN),
      1: conf(1, C),
    }
    expect(await lastDeployed({ recorded: null, listRuns: pages(runs), read: reader(evidence) })).toMatchObject({
      state: 'known',
      sha: A,
    })
  })

  it('skips a failure and a not_deployed run, and takes the newest confirmed one', async () => {
    const runs = [skip(4), failed(3), skip(2), skip(1)]
    const evidence: Record<number, Ev> = {
      4: { outcome: 'not_deployed', candidate_sha: C },
      3: { outcome: 'failed', candidate_sha: B },
      2: conf(2, B),
      1: conf(1, A),
    }
    expect(await lastDeployed({ recorded: null, listRuns: pages(runs), read: reader(evidence) })).toMatchObject({
      sha: B,
    })
  })

  it('is none, a proven first deployment, only when every run is readable and none was confirmed', async () => {
    const runs = [skip(2), failed(1)]
    const evidence: Record<number, Ev> = {
      2: { outcome: 'not_deployed', candidate_sha: C },
      1: { outcome: 'failed', candidate_sha: B },
    }
    expect(await lastDeployed({ recorded: null, listRuns: pages(runs), read: reader(evidence) })).toEqual({
      state: 'none',
    })
    expect(await lastDeployed({ recorded: null, listRuns: pages([]), read: reader({}) })).toEqual({ state: 'none' })
  })

  it('is unknown, not none, when a green run has expired or unreadable evidence', async () => {
    const runs = [skip(3), skip(2), skip(1)]
    const evidence: Record<number, Ev> = { 3: { outcome: 'not_deployed', candidate_sha: C } }
    const out = await lastDeployed({ recorded: null, listRuns: pages(runs), read: reader(evidence) })
    expect(out.state).toBe('unknown')
    expect(out.reason).toContain('2')
  })

  it('is unknown when confirmed evidence carries no usable SHA', async () => {
    const out = await lastDeployed({
      recorded: null,
      listRuns: pages([skip(1)]),
      read: reader({ 1: { outcome: 'confirmed', candidate_sha: 'nope' } }),
    })
    expect(out.state).toBe('unknown')
  })

  it('is unknown, not none, when the scan limit is hit before the history ends', async () => {
    const runs = Array.from({ length: 12 }, (_, i) => skip(12 - i))
    const evidence: Record<number, Ev> = {}
    for (const r of runs) evidence[r.id] = { outcome: 'not_deployed', candidate_sha: C }
    const out = await lastDeployed({ recorded: null, listRuns: pages(runs, 5), read: reader(evidence), maxScan: 10 })
    expect(out.state).toBe('unknown')
  })

  it('ignores a malformed deployment record (no SHA or no confirmation time) and falls back to the artifacts', async () => {
    const evidence = { 1: conf(1, A) }
    for (const recorded of [rec('not-a-sha'), { sha: B, runId: 9, confirmedAt: Number.NaN }]) {
      const out = await lastDeployed({ recorded, listRuns: pages([skip(1)]), read: reader(evidence) })
      expect(out).toMatchObject({ state: 'known', sha: A })
    }
  })
})

describe('a pending D2 run (a young unfinished run that may confirm a deploy)', () => {
  const pending = { state: 'pending', reason: 'D2 run 9 is in_progress: it may confirm a deploy' }
  it('freshness idles before 90 min and still alarms at 90 min while a D2 run is queued or unfinished', () => {
    expect(freshness({ ...base, nowMs: SLOT + 60 * MIN, deployed: pending })).toMatchObject({ action: 'none' })
    const late = freshness({ ...base, nowMs: SLOT + 100 * MIN, deployed: pending })
    expect(late.action).toBe('alarm')
    expect(late.reason).toContain('D2 run 9')
  })

  it('live defers only the SHA comparison: a healthy /healthz passes', async () => {
    const out = await liveVerdict({ body: { ok: true, revision: A }, deployed: pending, isAncestor: async () => false })
    expect(out.ok).toBe(true)
    expect(out.reason).toContain('D2 run 9')
  })

  it('live fails an unreachable, unhealthy or malformed /healthz while a D2 run is pending', async () => {
    for (const body of [null, { ok: false, revision: A }, { ok: true }, { ok: true, revision: 'nope' }]) {
      const out = await liveVerdict({ body, deployed: pending, isAncestor: async () => false })
      expect(out.ok, JSON.stringify(body)).toBe(false)
    }
  })
})

const CONFIRMED = '2026-11-20T07:30:00Z'

describe('deploymentRecord: what D2 writes durably after a confirmed deploy', () => {
  it('is a c00-doop deployment of the candidate SHA when the outcome is confirmed', () => {
    expect(
      deploymentRecord({ outcome: 'confirmed', candidate_sha: A, times: { confirmed: { utc: CONFIRMED } } }),
    ).toMatchObject({
      ref: A,
      environment: 'c00-doop',
      confirmedAt: CONFIRMED,
    })
  })

  it('is nothing for any other outcome or a malformed SHA', () => {
    for (const outcome of ['not_deployed', 'failed', 'rolled_back', 'superseded'])
      expect(deploymentRecord({ outcome, candidate_sha: A }), outcome).toBeNull()
    expect(deploymentRecord({ outcome: 'confirmed', candidate_sha: 'nope' })).toBeNull()
    expect(deploymentRecord({ outcome: 'confirmed' })).toBeNull()
  })
})

describe('the deployment record request (typed fields, read back)', () => {
  it('sends strings with -f and booleans with -F, so auto_merge and production_environment are JSON booleans', () => {
    expect(
      ghPostArgs('o/r', 'deployments', {
        ref: A,
        environment: 'c00-doop',
        auto_merge: false,
        production_environment: true,
      }),
    ).toEqual([
      'api',
      '-X',
      'POST',
      'repos/o/r/deployments',
      '-f',
      `ref=${A}`,
      '-f',
      'environment=c00-doop',
      '-F',
      'auto_merge=false',
      '-F',
      'production_environment=true',
    ])
  })

  const evidence = { outcome: 'confirmed', candidate_sha: A, times: { confirmed: { utc: CONFIRMED } } }
  const fake = (recorded: { sha: string; runId: number | null } | null) => {
    const calls: string[][] = []
    const inputs: (string | undefined)[] = []
    const gh = (args: string[], input?: string) => (calls.push(args), inputs.push(input), JSON.stringify({ id: 7 }))
    return { calls, inputs, gh, recordedSha: () => recorded }
  }

  it('posts the deployment as a JSON body with typed booleans and an empty required_contexts, then the success status, then reads it back', () => {
    const f = fake({ sha: A, runId: 123 })
    const out = recordDeployment({ repo: 'o/r', evidence, runId: '123', gh: f.gh, recordedSha: f.recordedSha })
    expect(out).toContain('recorded')
    expect(f.calls).toHaveLength(2)
    const [deployment, status] = f.calls as [string[], string[]]
    expect(deployment).toEqual(['api', '-X', 'POST', 'repos/o/r/deployments', '--input', '-'])
    const body = JSON.parse(f.inputs[0] ?? '')
    // CHE-10262: without required_contexts GitHub answers 409 when any check-run of the commit failed.
    expect(body.required_contexts).toEqual([])
    expect(body).toMatchObject({ ref: A, environment: 'c00-doop', auto_merge: false, production_environment: true })
    expect(body.description).toContain(`D2 run 123, confirmed ${CONFIRMED}`)
    expect(status).toContain('repos/o/r/deployments/7/statuses')
    expect(status.join(' ')).toContain('state=success')
  })

  it('fails when the record does not read back, so the D2 run goes red instead of losing the deploy', () => {
    const f = fake({ sha: B, runId: 99 })
    expect(() =>
      recordDeployment({ repo: 'o/r', evidence, runId: '123', gh: f.gh, recordedSha: f.recordedSha }),
    ).toThrow(/did not read back/)
    const none = fake(null)
    expect(() =>
      recordDeployment({ repo: 'o/r', evidence, runId: '123', gh: none.gh, recordedSha: none.recordedSha }),
    ).toThrow(/did not read back/)
  })

  it('fails when the write itself is refused, and posts no status for a deployment that was not created', () => {
    const calls: string[][] = []
    const gh = (args: string[]) => {
      calls.push(args)
      throw new Error('HTTP 403')
    }
    expect(() => recordDeployment({ repo: 'o/r', evidence, runId: '123', gh, recordedSha: () => null })).toThrow(/403/)
    expect(calls).toHaveLength(1)
  })

  it('fails, and posts nothing, when confirmed evidence has no confirmation time: the watchers could not order it', () => {
    const f = fake(null)
    expect(() =>
      recordDeployment({
        repo: 'o/r',
        evidence: { outcome: 'confirmed', candidate_sha: A },
        runId: '123',
        gh: f.gh,
        recordedSha: f.recordedSha,
      }),
    ).toThrow(/confirmation time/)
    expect(f.calls).toHaveLength(0)
  })

  it('records nothing for a run that did not confirm a deploy', () => {
    const f = fake(null)
    const out = recordDeployment({
      repo: 'o/r',
      evidence: { outcome: 'not_deployed', candidate_sha: A },
      runId: '123',
      gh: f.gh,
      recordedSha: f.recordedSha,
    })
    expect(out).toContain('nothing to record')
    expect(f.calls).toHaveLength(0)
  })
})

describe('c00Host: where the live watcher reads the host (CHE-9479)', () => {
  it('is the repo variable when set', () => {
    expect(c00Host({ DOOP_C00_HOST: 'doop.example.ts.net' })).toBe('doop.example.ts.net')
  })

  it('falls back to the documented default when the variable is unset or blank, never to an empty host', () => {
    expect(c00Host({})).toBe('congvc-c00.taila6fa8a.ts.net:34443')
    expect(c00Host({ DOOP_C00_HOST: '  ' })).toBe('congvc-c00.taila6fa8a.ts.net:34443')
  })

  it('has no scheme and no path', () => {
    expect(c00Host({})).not.toMatch(/[/]/)
  })
})

/* FP-02 and FP-03 (CHE-9956, S2): the skip reason the D2 evidence records reaches the freshness watcher, and a quiet slot
   is delivered only by fresh live evidence bound to that slot. */
const D2_WORKFLOW = readFileSync(new URL('../.github/workflows/cd-deploy.yml', import.meta.url), 'utf8')

type Ctx = Record<string, string>

// Evaluate one `${{ a || b }}` the way the runner picks a value: the first operand that is non-empty.
function evalExpr(raw: string, ctx: Ctx): string {
  const m = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(raw)
  if (!m) return raw
  for (const token of (m[1] ?? '').split('||').map((t) => t.trim())) {
    const value = ctx[token] ?? ''
    if (value !== '') return value
  }
  return ''
}

// The env the `Write the evidence` step gives buildEvidence, read from the real workflow file.
function evidenceEnv(ctx: Ctx): Record<string, string> {
  const doc = parseYaml(D2_WORKFLOW) as {
    jobs: Record<string, { steps?: { name?: string; env?: Record<string, string> }[] }>
  }
  const step = Object.values(doc.jobs)
    .flatMap((job) => job.steps ?? [])
    .find((s) => s.name === 'Write the evidence')
  if (!step?.env) throw new Error('cd-deploy.yml has no `Write the evidence` step with an env block')
  return Object.fromEntries(Object.entries(step.env).map(([k, v]) => [k, evalExpr(v, ctx)]))
}

function evidenceFor(skip: string) {
  const env = evidenceEnv({
    'needs.resolve.outputs.skip_reason': skip,
    'needs.deploy.outputs.skip_reason': '',
    'github.run_id': '42',
    'github.run_attempt': '1',
    'needs.resolve.outputs.mode': 'train',
    'needs.admit.outputs.candidate': B,
    'needs.admit.outputs.digest': `sha256:${'d'.repeat(64)}`,
  })
  return buildEvidence({ ...env, NOW_EPOCH: String(SLOT / 1000 + 3600) }) as Record<string, unknown>
}

// Like the CLI: the evidence goes through JSON and its skip reason is what freshness reads.
const roundTrip = (v: unknown) => JSON.parse(JSON.stringify(v)) as Record<string, unknown>
const behindAt = (offsetMin: number, extra: Record<string, unknown>) =>
  freshness({ ...base, nowMs: SLOT + offsetMin * MIN, candidate: { sha: B }, deployed: known(A), ...extra })

describe('FP-02: a skipped D2 gate reaches the freshness watcher through the evidence artifact', () => {
  it('FP-02 the workflow step writes the skip reason it was given, and the evidence keeps it', () => {
    expect(roundTrip(evidenceFor('suspended')).skip_reason).toBe('suspended')
    expect(roundTrip(evidenceFor('unreadable')).skip_reason).toBe('unreadable')
    expect(roundTrip(evidenceFor('busy')).skip_reason).toBe('busy')
  })

  it('FP-02 the step reads the resolve skip reason first, then the deploy one', () => {
    const env = evidenceEnv({
      'needs.resolve.outputs.skip_reason': '',
      'needs.deploy.outputs.skip_reason': 'armed',
    })
    expect(env.SKIP_REASON).toBe('armed')
  })

  it('FP-02 suspended and unreadable alarm at once with no dispatch, and a suspended one names Cheese as owner', () => {
    for (const skip of ['suspended', 'unreadable']) {
      const skipReason = roundTrip(evidenceFor(skip)).skip_reason as string
      const d = behindAt(60, { skipReason })
      expect(d.action).toBe('alarm')
      expect(d.reason).toContain(skip)
    }
    const suspended = behindAt(60, { skipReason: 'suspended' })
    expect(suspended.diagnosis).toEqual({ step: 'marker', reason: expect.any(String), owner: 'Cheese' })
  })

  it('FP-02 busy: no dispatch while a D2 run is active, exactly one dispatch after it ends, none after that one', () => {
    const skipReason = roundTrip(evidenceFor('busy')).skip_reason as string
    expect(skipReason).toBe('busy')
    expect(behindAt(60, { skipReason, d2RunActive: true }).action).toBe('none')
    expect(behindAt(60, { skipReason, d2RunActive: false, followUpD2: false }).action).toBe('dispatch')
    expect(behindAt(60, { skipReason, d2RunActive: false, followUpD2: true }).action).toBe('none')
  })

  it('FP-02 armed behaves like busy: waits while running, dispatches once after', () => {
    const skipReason = roundTrip(evidenceFor('armed')).skip_reason as string
    expect(behindAt(60, { skipReason, d2RunActive: true }).action).toBe('none')
    expect(behindAt(60, { skipReason, d2RunActive: false }).action).toBe('dispatch')
  })

  it('FP-02 a busy or armed run that ends after slot+90 min still gets its one dispatch, with the alarm', () => {
    for (const skip of ['busy', 'armed']) {
      const skipReason = roundTrip(evidenceFor(skip)).skip_reason as string
      // The skipped run is finished, so a D2 run exists since the slot; the 90 min alarm must not swallow the dispatch.
      const late = behindAt(120, { skipReason, d2RunsSinceSlot: 1, d2RunActive: false, followUpD2: false })
      expect(late.action).toBe('dispatch')
      expect(late.alarm).toBe(true)
      expect(late.reason).toContain(`the ${skip} run has ended`)
      // Still active at +120: no dispatch yet, alarm only.
      const active = behindAt(120, { skipReason, d2RunsSinceSlot: 2, d2RunActive: true })
      expect([active.action, active.alarm]).toEqual(['alarm', true])
      // The one dispatch already went out: never a second one, the alarm stays.
      const sent = behindAt(120, { skipReason, d2RunsSinceSlot: 2, followUpD2: true })
      expect([sent.action, sent.alarm]).toEqual(['alarm', true])
      // Just before 90 min the dispatch carries no alarm.
      const early = behindAt(89, { skipReason, d2RunsSinceSlot: 1 })
      expect([early.action, early.alarm]).toEqual(['dispatch', false])
    }
  })
})

describe('FP-03: a quiet slot is delivered only by fresh live evidence bound to the slot (option A)', () => {
  // The live run the artifact came from, and the slot's D2 run that skipped with `current`.
  const RUN = { id: 123, attempt: 1 }
  const bound = { run: RUN, slotSkip: 'current' }
  const quietAt = (offsetMin: number, quiet: Record<string, unknown> | null, runnerSeen = true) =>
    freshness({
      ...base,
      nowMs: SLOT + offsetMin * MIN,
      candidate: { sha: A },
      deployed: known(A),
      quiet,
      runnerSeen,
    })

  it('FP-03 with no live evidence, the quiet slot alarms at slot+90 min and not at 89', () => {
    const none = quietSlotProof({ evidence: null, slotMs: SLOT, sha: A, ...bound })
    expect(none.delivered).toBe(false)
    expect(quietAt(89, none).action).toBe('none')
    const alarm = quietAt(90, none)
    expect(alarm.action).toBe('alarm')
    expect(alarm.reason).toContain('no fresh live evidence')
  })

  it('FP-03 stale evidence observed before the slot does not deliver the slot', () => {
    const stale = liveEvidence({ body: { ok: true, revision: A }, observedMs: SLOT - 5 * MIN })
    const proof = quietSlotProof({ evidence: roundTrip(stale), slotMs: SLOT, sha: A, ...bound })
    expect(proof.delivered).toBe(false)
    expect(quietAt(90, proof).action).toBe('alarm')
  })

  it('FP-03 evidence naming another revision does not deliver the slot', () => {
    const wrong = liveEvidence({ body: { ok: true, revision: B }, observedMs: SLOT + 30 * MIN })
    const proof = quietSlotProof({ evidence: roundTrip(wrong), slotMs: SLOT, sha: A, ...bound })
    expect(proof.delivered).toBe(false)
    expect(quietAt(90, proof).action).toBe('alarm')
  })

  it('FP-03 unhealthy evidence for the right revision does not deliver the slot', () => {
    const sick = liveEvidence({ body: { ok: false, revision: A }, observedMs: SLOT + 30 * MIN })
    expect(quietSlotProof({ evidence: roundTrip(sick), slotMs: SLOT, sha: A, ...bound }).delivered).toBe(false)
  })

  it('FP-03 positive control: fresh healthy evidence for the slot target is idle at slot+100 min', () => {
    const fresh = liveEvidence({
      body: { ok: true, revision: A },
      observedMs: SLOT + 30 * MIN,
      runId: '123',
      runAttempt: '1',
    })
    const proof = quietSlotProof({ evidence: roundTrip(fresh), slotMs: SLOT, sha: A, ...bound })
    expect(proof.delivered).toBe(true)
    expect(quietAt(100, proof).action).toBe('none')
  })

  const freshEvidence = (runId?: string, runAttempt?: string) =>
    roundTrip(liveEvidence({ body: { ok: true, revision: A }, observedMs: SLOT + 30 * MIN, runId, runAttempt }))

  it('FP-03 evidence that names no run, or another run or attempt than the one it came from, does not deliver the slot', () => {
    const noRun = quietSlotProof({ evidence: freshEvidence(), slotMs: SLOT, sha: A, ...bound })
    expect(noRun.delivered).toBe(false)
    expect(noRun.reason).toContain('does not name the run')
    const otherRun = quietSlotProof({ evidence: freshEvidence('999', '1'), slotMs: SLOT, sha: A, ...bound })
    expect(otherRun.delivered).toBe(false)
    const otherAttempt = quietSlotProof({ evidence: freshEvidence('123', '2'), slotMs: SLOT, sha: A, ...bound })
    expect(otherAttempt.delivered).toBe(false)
    const unbound = quietSlotProof({ evidence: freshEvidence('123', '1'), slotMs: SLOT, sha: A, slotSkip: 'current' })
    expect(unbound.delivered).toBe(false)
    for (const p of [noRun, otherRun, otherAttempt, unbound]) expect(quietAt(90, p).action).toBe('alarm')
  })

  it('FP-03 the slot D2 run must have skipped with `current`: any other skip, or none, does not deliver the slot', () => {
    for (const slotSkip of [null, 'busy', 'armed', 'suspended', 'unreadable', 'off', 'other']) {
      const proof = quietSlotProof({ evidence: freshEvidence('123', '1'), slotMs: SLOT, sha: A, run: RUN, slotSkip })
      expect(proof.delivered).toBe(false)
      expect(proof.reason).toContain('`current`')
      expect(quietAt(90, proof).action).toBe('alarm')
    }
  })

  it('FP-03 two slots: evidence between slot 1 and slot 2 does not deliver slot 2; evidence after it does', () => {
    const SLOT2 = SLOT + 8 * 60 * MIN
    const at2 = (offsetMin: number, evidence: Record<string, unknown>) => {
      const proof = quietSlotProof({ evidence, slotMs: SLOT2, sha: A, ...bound })
      return freshness({
        ...base,
        nowMs: SLOT2 + offsetMin * MIN,
        candidate: { sha: A },
        deployed: known(A),
        quiet: proof,
      })
    }
    const live = (observedMs: number) =>
      roundTrip(liveEvidence({ body: { ok: true, revision: A }, observedMs, runId: '123', runAttempt: '1' }))
    const between = live(SLOT + 60 * MIN)
    expect(at2(90, between).action).toBe('alarm')
    const after = live(SLOT2 + 30 * MIN)
    expect(at2(100, after).action).toBe('none')
  })
})

describe('P1a: a confirmed deployment of the slot target delivers the slot; only a quiet slot needs live proof', () => {
  const confirmedEvidence = (over: Record<string, unknown> = {}) => ({
    schema: 1,
    run_id: '50',
    outcome: 'confirmed',
    skip_reason: null,
    candidate_sha: A,
    times: { confirmed: { utc: new Date(SLOT + 10 * MIN).toISOString().replace(/\.\d{3}Z$/, 'Z') } },
    ...over,
  })
  const at = (offsetMin: number, confirmed: Record<string, unknown> | null, quiet: Record<string, unknown> | null) =>
    freshness({
      ...base,
      nowMs: SLOT + offsetMin * MIN,
      candidate: { sha: A },
      deployed: known(A),
      confirmed,
      quiet,
    })
  const noLive = { delivered: false, reason: 'no live evidence since the slot' }

  it('P1a a scheduled slot that deployed and confirmed the target is idle at +100 min with no live evidence at all', () => {
    const confirmed = confirmedSinceSlot({ evidences: [roundTrip(confirmedEvidence())], slotMs: SLOT, sha: A })
    expect(confirmed.delivered).toBe(true)
    const d = at(100, confirmed, noLive)
    expect([d.action, d.alarm]).toEqual(['none', false])
    expect(d.reason).toContain('confirmed')
  })

  it('P1a a busy slot recovered by the one dispatch (busy skip, then a confirmed run) is idle at +100 min', () => {
    const busy = roundTrip(evidenceFor('busy'))
    const recovered = roundTrip(confirmedEvidence({ run_id: '51', mode: 'train' }))
    const confirmed = confirmedSinceSlot({ evidences: [recovered, busy], slotMs: SLOT, sha: A })
    expect(confirmed.delivered).toBe(true)
    expect(at(100, confirmed, noLive).action).toBe('none')
  })

  it('P1a a confirmation that does not count leaves the quiet slot to its live proof and the +90 alarm', () => {
    const wrongSha = confirmedEvidence({ candidate_sha: B })
    const beforeSlot = confirmedEvidence({ times: { confirmed: { utc: new Date(SLOT - MIN).toISOString() } } })
    const noTime = confirmedEvidence({ times: { confirmed: null } })
    for (const e of [
      wrongSha,
      beforeSlot,
      noTime,
      confirmedEvidence({ outcome: 'failed' }),
      confirmedEvidence({ outcome: 'skipped' }),
      confirmedEvidence({ schema: 2 }),
      null,
    ]) {
      const confirmed = confirmedSinceSlot({ evidences: [e], slotMs: SLOT, sha: A })
      expect(confirmed.delivered).toBe(false)
      const d = at(100, confirmed, noLive)
      expect(d.action).toBe('alarm')
      expect(d.reason).toContain('no fresh live evidence')
    }
  })

  it('P1a a confirmed deployment of the target does not hide a candidate that is still behind', () => {
    const d = freshness({
      ...base,
      nowMs: SLOT + 100 * MIN,
      candidate: { sha: B },
      deployed: known(A),
      d2RunsSinceSlot: 1,
      confirmed: confirmedSinceSlot({ evidences: [confirmedEvidence()], slotMs: SLOT, sha: B }),
    })
    expect(d.action).toBe('alarm')
  })
})

describe('FP-02 diagnosis: the step and owner an alarm names', () => {
  it('FP-02 a failed D1 build names the PR author, a suspended marker names Cheese, and a clean state names nobody', () => {
    expect(diagnose({ d1Red: true, d1Author: 'alice' })).toEqual({
      step: 'D1',
      reason: 'the D1 image build failed',
      owner: 'alice',
    })
    expect(diagnose({ markerSuspended: true })?.owner).toBe('Cheese')
    expect(diagnose({})).toBeNull()
  })
})

describe('FP-05: the slot candidate is the newest one that was on cheese/main at the slot', () => {
  const OLD = 'c0'.repeat(20)
  const run = (sha: string, createdAt: string, id = 1, conclusion = 'success') => ({
    id,
    head_sha: sha,
    event: 'push',
    conclusion,
    created_at: createdAt,
  })
  // 07:17Z slot; the deployed 0ce3040 was confirmed before it; PR #173 merged at 08:40Z; now is 09:35Z.
  const at = (candidate: Record<string, unknown>, offsetMin: number) =>
    freshness({ ...base, nowMs: SLOT + offsetMin * MIN, candidate, deployed: known(OLD) })

  it('FP-05 a candidate merged after the slot is idle until the next slot: no alarm, no dispatch', () => {
    const d = at({ sha: B, createdMs: Date.UTC(2026, 10, 20, 8, 40) }, 138)
    expect(d.action).toBe('none')
    expect(d.reason).toBe(`candidate ${B.slice(0, 7)} merged after the slot; due at the next slot`)
  })

  it('FP-05 the same candidate created before the slot alarms as before', () => {
    const d = at({ sha: B, createdMs: Date.UTC(2026, 10, 20, 7, 0) }, 138)
    // CHE-10498: no D2 run since the slot at 90 min or later, so one backup dispatch goes out with the alarm.
    expect(d.action).toBe('dispatch')
    expect(d.alarm).toBe(true)
    expect(d.reason).toContain('138 min after the slot')
  })

  it('FP-05 a candidate merged after the slot never dispatches, even past 45 min', () => {
    expect(at({ sha: B, createdMs: SLOT + 50 * MIN }, 60).action).toBe('none')
  })

  it('FP-05 slotCandidate skips runs created after the slot and takes the newest one before it', () => {
    const runs = [
      run(B, '2026-11-20T08:40:00Z', 3),
      run(A, '2026-11-20T07:16:59Z', 2),
      run(OLD, '2026-11-20T03:00:00Z', 1),
    ]
    expect(slotCandidate(runs, SLOT)).toEqual({ sha: A, runId: 2, createdMs: Date.UTC(2026, 10, 20, 7, 16, 59) })
    // a run created exactly at the slot instant counts as on main at the slot
    expect(slotCandidate([run(B, '2026-11-20T07:17:00Z')], SLOT)?.sha).toBe(B)
  })

  it('FP-05 slotCandidate skips a build that finished after the slot and takes the older ready one', () => {
    const runs = [
      { ...run(B, '2026-11-20T07:07:00Z', 2), updated_at: '2026-11-20T07:37:00Z' },
      { ...run(A, '2026-11-20T03:00:00Z', 1), updated_at: '2026-11-20T04:00:00Z' },
    ]
    expect(slotCandidate(runs, SLOT)?.sha).toBe(A)
  })

  it('FP-05 a later candidate that D2 already deployed is the candidate, so the older slot one is not called undelivered', () => {
    const runs = [run(B, '2026-11-20T08:40:00Z', 3), run(A, '2026-11-20T07:00:00Z', 2)]
    const picked = slotCandidate(runs, SLOT, B)
    expect(picked?.sha).toBe(B)
    expect(slotCandidate(runs, SLOT, C)?.sha).toBe(A)
  })

  it('FP-03 a later candidate that D2 deployed is delivered only by live evidence: absent alarms at +90, fresh is idle', () => {
    const runs = [run(B, '2026-11-20T08:40:00Z', 3), run(A, '2026-11-20T07:00:00Z', 2)]
    const picked = slotCandidate(runs, SLOT, B)
    const later = (offsetMin: number, quiet: unknown) =>
      freshness({ ...base, nowMs: SLOT + offsetMin * MIN, candidate: picked, deployed: known(B), quiet })
    const bound = { run: { id: 7, attempt: 1 }, slotSkip: 'current' }
    const none = quietSlotProof({ evidence: null, slotMs: SLOT, sha: B, ...bound })
    expect(later(89, none).action).toBe('none')
    const missing = later(100, none)
    expect([missing.action, missing.alarm]).toEqual(['alarm', true])
    expect(missing.reason).toContain('no fresh live evidence')
    const fresh = roundTrip(
      liveEvidence({ body: { ok: true, revision: B }, observedMs: SLOT + 95 * MIN, runId: '7', runAttempt: '1' }),
    )
    const proof = quietSlotProof({ evidence: fresh, slotMs: SLOT, sha: B, ...bound })
    expect(later(100, proof).action).toBe('none')
    // evidence for the older slot candidate does not deliver the later one
    const old = roundTrip(
      liveEvidence({ body: { ok: true, revision: A }, observedMs: SLOT + 95 * MIN, runId: '7', runAttempt: '1' }),
    )
    expect(later(100, quietSlotProof({ evidence: old, slotMs: SLOT, sha: B, ...bound })).action).toBe('alarm')
    // a merged-after-slot candidate that D2 has NOT deployed is still not due
    const undeployed = freshness({ ...base, nowMs: SLOT + 100 * MIN, candidate: picked, deployed: known(A) })
    expect(undeployed.action).toBe('none')
  })

  it('FP-05 slotCandidate ignores failed and non-push runs, and gives null when none was there at the slot', () => {
    expect(slotCandidate([run(A, '2026-11-20T06:00:00Z', 1, 'failure')], SLOT)).toBeNull()
    expect(slotCandidate([{ ...run(A, '2026-11-20T06:00:00Z'), event: 'workflow_dispatch' }], SLOT)).toBeNull()
    expect(slotCandidate([run(B, '2026-11-20T08:40:00Z')], SLOT)).toBeNull()
  })
})

/* FP-03 through the real CLI: `cd-watch live` writes the evidence file, the file travels as an artifact, and `cd-watch
   freshness` reads it back. Only the edges are faked: a `gh` on PATH that serves the GitHub facts and artifacts, and a
   preload that fixes the clock and /healthz. */
describe('FP-03: the real live CLI evidence reaches the real freshness CLI through the artifact', () => {
  const CLI = path.resolve(import.meta.dirname, '../scripts/cd-watch.mjs')
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs')
const fx = JSON.parse(fs.readFileSync(process.env.FAKE_FIXTURE, 'utf8'))
const args = process.argv.slice(2)
if (args[0] === 'api' && !args.includes('-X')) {
  const route = args[1]
  const hit = fx.routes.find(([needle]) => route.includes(needle))
  if (!hit) { console.error('fake gh: no route for ' + route); process.exit(1) }
  const fail = hit[1] && hit[1].$fail
  if (fail) {
    if (fail.stderr) process.stderr.write(fail.stderr)
    if (fail.signal) process.kill(process.pid, fail.signal)
    else process.exit(fail.code ?? 1)
  } else process.stdout.write(JSON.stringify(hit[1]))
} else if (args[0] === 'run' && args[1] === 'download') {
  const key = args[2] + ':' + args[args.indexOf('--name') + 1]
  const file = fx.artifacts[key]
  if (!file) { console.error('no valid artifacts found to download'); process.exit(1) }
  fs.copyFileSync(file.from, require('node:path').join(args[args.indexOf('--dir') + 1], file.as))
} else if (fx.failWrites) {
  fs.appendFileSync(fx.log, args.join(' ') + '\\n')
  process.stderr.write('HTTP 403: Resource not accessible by integration')
  process.exit(1)
} else {
  fs.appendFileSync(fx.log, args.join(' ') + '\\n')
  process.stdout.write('{}')
}
`
  const PRELOAD = `
const now = Number(process.env.FAKE_NOW)
Date.now = () => now
globalThis.fetch = async () => new Response(process.env.FAKE_HEALTHZ, { status: Number(process.env.FAKE_HTTP_STATUS ?? 200) })
`

  function box() {
    const dir = mkdtempSync(path.join(tmpdir(), 'cd-watch-cli-'))
    dirs.push(dir)
    writeFileSync(path.join(dir, 'gh'), FAKE_GH)
    chmodSync(path.join(dir, 'gh'), 0o755)
    writeFileSync(path.join(dir, 'preload.mjs'), PRELOAD)
    return dir
  }
  function run(dir: string, args: string[], env: Record<string, string>) {
    const fixturePath = path.join(dir, 'fixture.json')
    const invoke = (commands: string[], overrides: Record<string, string> = {}) =>
      spawnSync(process.execPath, ['--import', path.join(dir, 'preload.mjs'), CLI, ...commands], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${process.env.PATH ?? ''}`,
          FAKE_FIXTURE: fixturePath,
          REPO: 'o/r',
          DOOP_DEPLOY_TRAIN: 'on',
          DOOP_DEPLOY_BRANCH: 'cheese/main',
          ...env,
          ...overrides,
        },
      })
    if (args[0] !== 'live') return invoke(args)
    const observationRunId = '99001'
    const observation = invoke(['observe-live'], { GITHUB_RUN_ID: observationRunId, GITHUB_RUN_ATTEMPT: '1' })
    expect(observation.status, observation.stderr).toBe(0)
    const fx = JSON.parse(readFileSync(fixturePath, 'utf8'))
    const observationRoute = 'workflows/cd-deploy.yml/runs?branch='
    fx.routes = fx.routes.filter(([key]: [string]) => key !== observationRoute)
    fx.routes.unshift([observationRoute, { total_count: 1, workflow_runs: [{ id: Number(observationRunId) }] }])
    fx.artifacts[`${observationRunId}:c00-live-observation`] = {
      from: path.join(dir, 'c00-live-observation.json'),
      as: 'c00-live-observation.json',
    }
    writeFileSync(fixturePath, JSON.stringify(fx))
    const verdict = invoke(args)
    return { ...verdict, stdout: observation.stdout + verdict.stdout }
  }

  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')

  // One quiet slot: A is on main since before the slot, D2 confirmed A before it, and the slot's D2 run skipped.
  function fixture(dir: string, opts: { liveRunId: number; liveAttempt: number; slotSkip: string | null }) {
    const evidenceFile = path.join(dir, 'live-evidence.json')
    const d2Evidence = path.join(dir, 'deploy-evidence.json')
    writeFileSync(d2Evidence, JSON.stringify({ skip_reason: opts.slotSkip, outcome: 'skipped' }))
    const d1 = { id: 1, head_sha: A, event: 'push', conclusion: 'success', created_at: iso(SLOT - 4 * 60 * MIN) }
    const record = { id: 5, sha: A, description: `D2 run 1, confirmed ${iso(SLOT - 5 * 60 * MIN)}` }
    const fx = {
      log: path.join(dir, 'gh.log'),
      routes: [
        ['workflows/image.yml/runs', { workflow_runs: [d1] }],
        [
          'workflows/cd-deploy.yml/runs?created',
          {
            total_count: 1,
            workflow_runs: [{ id: 50, status: 'completed', conclusion: 'success', created_at: iso(SLOT + MIN) }],
          },
        ],
        ['workflows/cd-deploy.yml/runs?per_page=100', { workflow_runs: [] }],
        ['deployments/5/statuses', [{ state: 'success' }]],
        ['deployments?environment', [record]],
        [
          'workflows/cd-live-revision.yml/runs',
          {
            workflow_runs: [
              {
                id: opts.liveRunId,
                run_attempt: opts.liveAttempt,
                status: 'completed',
                created_at: iso(SLOT + 30 * MIN),
              },
            ],
          },
        ],
      ],
      artifacts: {
        '50:deploy-evidence': { from: d2Evidence, as: 'deploy-evidence.json' },
        [`${opts.liveRunId}:live-evidence`]: { from: evidenceFile, as: 'live-evidence.json' },
      },
    }
    writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
    return evidenceFile
  }

  // `cd-watch live` at slot+30 min as run 777 attempt 1, then `cd-watch freshness` at `freshAt`.
  function scenario(
    opts: { liveRunId: number; liveAttempt: number; slotSkip: string | null; healthz?: object },
    freshAt: number,
  ) {
    const dir = box()
    const evidenceFile = fixture(dir, opts)
    const live = run(dir, ['live'], {
      LIVE_EVIDENCE_OUT: evidenceFile,
      GITHUB_RUN_ID: '777',
      GITHUB_RUN_ATTEMPT: '1',
      FAKE_NOW: String(SLOT + 30 * MIN),
      FAKE_HEALTHZ: JSON.stringify(opts.healthz ?? { ok: true, revision: A }),
    })
    const fresh = run(dir, ['freshness'], { FAKE_NOW: String(freshAt), FAKE_HEALTHZ: '{}' })
    return { live, fresh, evidence: JSON.parse(readFileSync(evidenceFile, 'utf8')) as Record<string, unknown> }
  }

  // Behavioural FP-03 through the real freshness CLI only: the live evidence artifact is written by hand, so the test
  // needs nothing the watcher gained later (no helper, no `live` command) and fails at the watcher's decision on any
  // revision that does not read live evidence for a quiet slot.
  function artifactScenario(evidence: Record<string, unknown> | null, freshAt: number) {
    const dir = box()
    const evidenceFile = fixture(dir, { liveRunId: 777, liveAttempt: 1, slotSkip: 'current' })
    if (evidence) writeFileSync(evidenceFile, JSON.stringify(evidence))
    else {
      const fx = JSON.parse(readFileSync(path.join(dir, 'fixture.json'), 'utf8'))
      delete fx.artifacts['777:live-evidence']
      writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
    }
    return run(dir, ['freshness'], { FAKE_NOW: String(freshAt), FAKE_HEALTHZ: '{}' })
  }
  const handEvidence = (over: Record<string, unknown>) => ({
    schema: 1,
    revision: A,
    ok: true,
    observed_at: iso(SLOT + 30 * MIN),
    run_id: 777,
    run_attempt: 1,
    ...over,
  })

  // One CLI run per test: each spawns the real watcher (about 2 s on a loaded CI runner), so the explicit timeout
  // keeps a slow shard from failing on vitest's 5 s default instead of on the watcher's decision.
  const CLI_TIMEOUT = 30_000
  it(
    'FP-03 behaviour: fresh live evidence for the slot target does not alarm a quiet slot at +100 min',
    () => {
      const r = artifactScenario(handEvidence({}), SLOT + 100 * MIN)
      expect(r.status, r.stdout + r.stderr).toBe(0)
      expect(r.stdout).toContain('cd-watch freshness: none:')
    },
    CLI_TIMEOUT,
  )
  it.each([
    ['absent', () => null],
    ['stale', () => handEvidence({ observed_at: iso(SLOT - 5 * MIN) })],
    ['wrong-revision', () => handEvidence({ revision: B })],
  ])(
    'FP-03 behaviour: %s live evidence alarms a quiet slot at +100 min',
    (_name, evidence) => {
      const r = artifactScenario(evidence(), SLOT + 100 * MIN)
      expect(r.stdout).toContain('cd-watch freshness: alarm:')
      expect(r.status).toBe(1)
    },
    CLI_TIMEOUT,
  )

  it('refuses non-200 health evidence even when its body claims a healthy revision', () => {
    const dir = box()
    const evidenceFile = fixture(dir, { liveRunId: 777, liveAttempt: 1, slotSkip: 'current' })
    const live = run(dir, ['live'], {
      LIVE_EVIDENCE_OUT: evidenceFile,
      GITHUB_RUN_ID: '777',
      GITHUB_RUN_ATTEMPT: '1',
      FAKE_NOW: String(SLOT + 30 * MIN),
      FAKE_HEALTHZ: JSON.stringify({ ok: true, revision: A }),
      FAKE_HTTP_STATUS: '503',
    })
    expect(live.status).toBe(1)
    expect(live.stdout).toContain('HTTP 503')
    expect(JSON.parse(readFileSync(evidenceFile, 'utf8'))).toMatchObject({ revision: null, ok: false })
  })

  it('FP-03 positive control: the evidence of run 777.1 for the slot target delivers the quiet slot at +100 min', () => {
    const r = scenario({ liveRunId: 777, liveAttempt: 1, slotSkip: 'current' }, SLOT + 100 * MIN)
    expect(r.live.status, r.live.stderr + r.live.stdout).toBe(0)
    expect(r.evidence).toMatchObject({ schema: 1, revision: A, ok: true, run_id: 777, run_attempt: 1 })
    expect(r.fresh.status, r.fresh.stdout + r.fresh.stderr).toBe(0)
    expect(r.fresh.stdout).toContain('cd-watch freshness: none:')
    expect(r.fresh.stdout).toContain('live run 777.1')
  })

  it('FP-03 evidence from another run than the live run it was downloaded from alarms at +100 min', () => {
    const r = scenario({ liveRunId: 888, liveAttempt: 1, slotSkip: 'current' }, SLOT + 100 * MIN)
    expect(r.fresh.status).toBe(1)
    expect(r.fresh.stdout).toContain('cd-watch freshness: alarm:')
    expect(r.fresh.stdout).toContain('not the live run it came from')
  })

  it('FP-03 evidence of another attempt than the live run attempt alarms at +100 min', () => {
    const r = scenario({ liveRunId: 777, liveAttempt: 2, slotSkip: 'current' }, SLOT + 100 * MIN)
    expect(r.fresh.status).toBe(1)
    expect(r.fresh.stdout).toContain('not the live run it came from')
  })

  it('FP-03 a slot whose D2 run did not skip with `current` is not delivered by that evidence', () => {
    const r = scenario({ liveRunId: 777, liveAttempt: 1, slotSkip: 'busy' }, SLOT + 100 * MIN)
    expect(r.fresh.status).toBe(1)
    expect(r.fresh.stdout).toContain('did not skip with `current`')
  })

  it('FP-03 unhealthy live evidence from the real CLI alarms at +100 min and idles before +90', () => {
    const sick = scenario(
      { liveRunId: 777, liveAttempt: 1, slotSkip: 'current', healthz: { ok: false, revision: A } },
      SLOT + 100 * MIN,
    )
    expect(sick.evidence.ok).toBe(false)
    expect(sick.fresh.status).toBe(1)
    const early = scenario({ liveRunId: 777, liveAttempt: 1, slotSkip: 'busy' }, SLOT + 80 * MIN)
    expect(early.fresh.status).toBe(0)
  })
  // A slot whose D2 run(s) deployed the target: `d2` lists the runs created since the slot, newest first, with their
  // deploy-evidence. No live-revision run exists at all, so only the confirmation can deliver the slot.
  function deployScenario(d2: Array<{ id: number; evidence: Record<string, unknown> }>, freshAt: number) {
    const dir = box()
    const files: Record<string, { from: string; as: string }> = {}
    for (const r of d2) {
      const file = path.join(dir, `deploy-evidence-${r.id}.json`)
      writeFileSync(file, JSON.stringify(r.evidence))
      files[`${r.id}:deploy-evidence`] = { from: file, as: 'deploy-evidence.json' }
    }
    const confirmedAt = iso(SLOT + 10 * MIN)
    const d1 = { id: 1, head_sha: A, event: 'push', conclusion: 'success', created_at: iso(SLOT - 4 * 60 * MIN) }
    const record = { id: 5, sha: A, description: `D2 run ${d2[0]?.id}, confirmed ${confirmedAt}` }
    const fx = {
      log: path.join(dir, 'gh.log'),
      routes: [
        ['workflows/image.yml/runs', { workflow_runs: [d1] }],
        [
          'workflows/cd-deploy.yml/runs?created',
          {
            total_count: d2.length,
            workflow_runs: d2.map((r, i) => ({
              id: r.id,
              status: 'completed',
              conclusion: 'success',
              created_at: iso(SLOT + (d2.length - i) * MIN),
            })),
          },
        ],
        ['workflows/cd-deploy.yml/runs?per_page=100', { workflow_runs: [] }],
        ['deployments/5/statuses', [{ state: 'success' }]],
        ['deployments?environment', [record]],
        ['workflows/cd-live-revision.yml/runs', { workflow_runs: [] }],
      ],
      artifacts: files,
    }
    writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
    return run(dir, ['freshness'], { FAKE_NOW: String(freshAt), FAKE_HEALTHZ: '{}' })
  }
  const confirmedRun = (id: number) => ({
    schema: 1,
    run_id: String(id),
    skip_reason: null,
    outcome: 'confirmed',
    candidate_sha: A,
    times: { confirmed: { utc: iso(SLOT + 10 * MIN) } },
  })

  it('P1a a scheduled slot that deployed and confirmed the target is idle at +100 min through the real CLI', () => {
    const r = deployScenario([{ id: 50, evidence: confirmedRun(50) }], SLOT + 100 * MIN)
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('cd-watch freshness: none:')
    expect(r.stdout).toContain('D2 run 50 confirmed')
  })

  it('P1a a busy slot recovered by the one dispatch is idle at +100 min through the real CLI', () => {
    const busy = { schema: 1, run_id: '50', skip_reason: 'busy', outcome: 'not_deployed', candidate_sha: null }
    const r = deployScenario(
      [
        { id: 51, evidence: confirmedRun(51) },
        { id: 50, evidence: busy },
      ],
      SLOT + 100 * MIN,
    )
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('cd-watch freshness: none:')
    expect(r.stdout).toContain('D2 run 51 confirmed')
  })

  // Review round 4: a newer build that landed before the slot but finished after it must not hide an older, ready,
  // undelivered target. Both builds go through the real freshness CLI; the deployed SHA is neither.
  it('FP-05 a newer build finished after the slot does not hide an older undelivered target (real CLI)', () => {
    const dir = box()
    const older = {
      id: 1,
      head_sha: A,
      event: 'push',
      conclusion: 'success',
      created_at: iso(SLOT - 4 * 60 * MIN),
      updated_at: iso(SLOT - 3 * 60 * MIN),
    }
    const newer = {
      id: 2,
      head_sha: B,
      event: 'push',
      conclusion: 'success',
      created_at: iso(SLOT - 10 * MIN),
      updated_at: iso(SLOT + 20 * MIN),
    }
    const record = { id: 5, sha: 'c'.repeat(40), description: `D2 run 9, confirmed ${iso(SLOT - 20 * 60 * MIN)}` }
    const fx = {
      log: path.join(dir, 'gh.log'),
      routes: [
        ['workflows/image.yml/runs', { workflow_runs: [newer, older] }],
        ['workflows/cd-deploy.yml/runs?created', { total_count: 0, workflow_runs: [] }],
        ['workflows/cd-deploy.yml/runs?per_page=100', { workflow_runs: [] }],
        ['deployments/5/statuses', [{ state: 'success' }]],
        ['deployments?environment', [record]],
        ['workflows/cd-live-revision.yml/runs', { workflow_runs: [] }],
      ],
      artifacts: {},
    }
    writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
    const r = run(dir, ['freshness'], { FAKE_NOW: String(SLOT + 100 * MIN), FAKE_HEALTHZ: '{}' })
    expect(r.stdout).toContain(`candidate ${A.slice(0, 7)} is ahead of the last successful D2`)
    expect(r.stdout).toMatch(/alarm|dispatch/)
    expect(r.status, r.stdout + r.stderr).toBe(1)
  })

  /* RC-268 review round 1 (ReviewMan P1). A finished Image run starts D2 (`workflow_run`). When that D1 run failed, the
     gate turns the start down at `resolve`, and that run must not count as the slot's D2 run: with the cron missed, it
     turned the backup dispatch at +46 min into idle and at +91 min into an alarm only. The turned-down run's evidence
     comes from the real gate and the real evidence builder, so a rejection that reads like any other skip fails here. */
  const C = 'c'.repeat(40)
  async function rejectedStart(id: number) {
    const out = await decideRun({
      event: 'workflow_run',
      actor: 'congvc-dev',
      trigger: 'congvc-dev',
      attempt: '1',
      inputs: {},
      extra: '',
      repo: 'o/r',
      runId: String(id),
      branch: 'cheese/main',
      upstream: { conclusion: 'failure', event: 'push', branch: 'cheese/main', repo: 'o/r' },
      vars: { DOOP_DEPLOY_TRAIN: 'on', MAIN_RED_PAUSED: '' },
      ghApi: async (p: string) => {
        throw new Error(`unexpected read ${p}`)
      },
    })
    expect(out).toMatchObject({ go: false, skip: true })
    const skipped = { DEPLOY_RESULT: 'skipped', DELAY_RESULT: 'skipped', CONFIRM_RESULT: 'skipped' }
    return buildEvidence({
      ...skipped,
      RUN_ID: String(id),
      RUN_ATTEMPT: '1',
      MODE: out.mode ?? '',
      SKIP_REASON: out.skipReason ?? '',
      RESOLVE_RESULT: 'success',
      ADMIT_RESULT: 'skipped',
      ROLLBACK_RESULT: 'skipped',
    })
  }
  // A missed cron: green candidate A built hours before the slot, C00 on the older C, a failed D1 run after the slot, and
  // `d2` the D2 runs created since the slot (newest first) with their event and deploy-evidence.
  function missedSlot(d2: Array<{ id: number; event: string; evidence: Record<string, unknown> }>, freshAt: number) {
    const dir = box()
    const files: Record<string, { from: string; as: string }> = {}
    for (const r of d2) {
      const file = path.join(dir, `deploy-evidence-${r.id}.json`)
      writeFileSync(file, JSON.stringify(r.evidence))
      files[`${r.id}:deploy-evidence`] = { from: file, as: 'deploy-evidence.json' }
    }
    const green = {
      id: 1,
      head_sha: A,
      event: 'push',
      conclusion: 'success',
      run_attempt: 1,
      created_at: iso(SLOT - 4 * 60 * MIN),
      updated_at: iso(SLOT - 3 * 60 * MIN),
    }
    const red = {
      ...green,
      id: 2,
      head_sha: B,
      conclusion: 'failure',
      run_attempt: 2,
      created_at: iso(SLOT + 20 * MIN),
    }
    // A confirmed deploy also writes its deployment record (the evidence job's last step); otherwise C00 runs C.
    const deployed = d2.find((r) => r.evidence.outcome === 'confirmed')
    const record = deployed
      ? { id: 5, sha: A, description: `D2 run ${deployed.id}, confirmed ${iso(SLOT + 10 * MIN)}` }
      : { id: 5, sha: C, description: `D2 run 9, confirmed ${iso(SLOT - 20 * 60 * MIN)}` }
    const runs = d2.map((r, i) => ({
      id: r.id,
      event: r.event,
      status: 'completed',
      conclusion: 'success',
      created_at: iso(SLOT + (d2.length - i) * MIN),
      updated_at: iso(SLOT + (d2.length - i) * MIN + 30_000),
    }))
    const fx = {
      log: path.join(dir, 'gh.log'),
      routes: [
        ['workflows/image.yml/runs', { workflow_runs: [red, green] }],
        ['workflows/cd-deploy.yml/runs?created', { total_count: runs.length, workflow_runs: runs }],
        ['workflows/cd-deploy.yml/runs?per_page=100&page=1', { workflow_runs: runs }],
        ['workflows/cd-deploy.yml/runs?per_page=100&page=', { workflow_runs: [] }],
        ['deployments/5/statuses', [{ state: 'success' }]],
        ['deployments?environment', [record]],
        ['workflows/cd-live-revision.yml/runs', { workflow_runs: [] }],
      ],
      artifacts: files,
    }
    writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
    const r = run(dir, ['freshness'], { FAKE_NOW: String(freshAt), FAKE_HEALTHZ: '{}' })
    const log = (() => {
      try {
        return readFileSync(fx.log, 'utf8')
      } catch {
        return ''
      }
    })()
    return { ...r, dispatched: log.includes('cd-deploy.yml/dispatches') }
  }

  it('RC-268 turnedDown drops only finished workflow_run starts whose own evidence says upstream', async () => {
    const ev: Record<number, Record<string, unknown> | null> = {
      1: { skip_reason: 'upstream' },
      2: { skip_reason: 'upstream' },
      3: { skip_reason: 'upstream' },
      4: { skip_reason: 'busy' },
      5: null,
    }
    const runs = [
      { id: 1, event: 'workflow_run', status: 'completed' },
      { id: 2, event: 'schedule', status: 'completed' },
      { id: 3, event: 'workflow_run', status: 'in_progress' },
      { id: 4, event: 'workflow_run', status: 'completed' },
      { id: 5, event: 'workflow_run', status: 'completed' },
    ]
    const drop = await watch.turnedDown(runs, async (id: number) => ev[id])
    expect([...drop]).toEqual([1])
    expect(watch.slotRuns({ total_count: 5, workflow_runs: runs }, drop)).toEqual({
      total_count: 4,
      workflow_runs: runs.slice(1),
    })
  })

  it(
    'RC-268 a D2 start the gate turned down for a failed Image does not hide a missed slot at +46 min: one dispatch',
    async () => {
      const r = missedSlot([{ id: 60, event: 'workflow_run', evidence: await rejectedStart(60) }], SLOT + 46 * MIN)
      expect(r.stdout, r.stdout + r.stderr).toContain('cd-watch freshness: dispatch:')
      expect(r.stdout).toContain('no D2 run since the slot')
      expect(r.dispatched).toBe(true)
      expect(r.status).toBe(0)
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-268 the same missed slot at +91 min alarms and still sends the one dispatch',
    async () => {
      const r = missedSlot([{ id: 60, event: 'workflow_run', evidence: await rejectedStart(60) }], SLOT + 91 * MIN)
      expect(r.stdout, r.stdout + r.stderr).toContain('cd-watch freshness: dispatch:')
      expect(r.stdout).toContain('::error::D2 is overdue')
      expect(r.dispatched).toBe(true)
      expect(r.status).toBe(1)
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-268 control: a real deployment started by a green Image delivers the slot, so nothing is dispatched',
    async () => {
      const r = missedSlot(
        [
          { id: 61, event: 'workflow_run', evidence: confirmedRun(61) },
          { id: 60, event: 'workflow_run', evidence: await rejectedStart(60) },
        ],
        SLOT + 46 * MIN,
      )
      expect(r.stdout, r.stdout + r.stderr).toContain('cd-watch freshness: none:')
      expect(r.stdout).toContain('D2 run 61 confirmed')
      expect(r.dispatched).toBe(false)
      expect(r.status).toBe(0)
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-268 control: only a proven turned-down start is left out; any other skipped run still counts for the slot',
    () => {
      const paused = { schema: 1, run_id: '62', skip_reason: 'other', outcome: 'not_deployed', candidate_sha: null }
      for (const event of ['schedule', 'workflow_run']) {
        const r = missedSlot([{ id: 62, event, evidence: paused }], SLOT + 46 * MIN)
        expect(r.stdout, event + r.stdout + r.stderr).toContain('a D2 run exists since the slot')
        expect(r.dispatched).toBe(false)
      }
    },
    CLI_TIMEOUT,
  )

  it('P1a a run that skipped `current` with no live evidence still alarms at +100 min through the real CLI', () => {
    const current = { schema: 1, run_id: '50', skip_reason: 'current', outcome: 'not_deployed', candidate_sha: null }
    const r = deployScenario([{ id: 50, evidence: current }], SLOT + 100 * MIN)
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('no fresh live evidence')
  })

  /* RC-147: run 50514663154 failed with `gh api …/cd-deploy.yml/runs?per_page=100&page=1 failed:` and nothing after it.
     A page of 100 real D2 runs is about 1.06 MB, over Node's 1 MiB spawnSync default, so gh was killed (ENOBUFS) with
     no stderr. `history` serves the D2 run list page by page; `record` is the newest deployment record. */
  const RECORD_AT = SLOT - 5 * 60 * MIN
  const oldRun = (id: number) => ({
    id,
    status: 'completed',
    conclusion: 'success',
    created_at: iso(RECORD_AT - 3 * 60 * MIN),
    updated_at: iso(RECORD_AT - 2 * 60 * MIN),
    // The real API returns about 10 KB per run (head_commit, repository, actor…): 100 of these pass 1 MiB.
    pad: 'x'.repeat(11_000),
  })
  function historyBox(history: Array<[string, unknown]>, artifacts: Record<string, { from: string; as: string }> = {}) {
    const dir = box()
    const d1 = { id: 1, head_sha: A, event: 'push', conclusion: 'success', created_at: iso(SLOT - 6 * 60 * MIN) }
    const record = { id: 5, sha: A, description: `D2 run 1, confirmed ${iso(RECORD_AT)}` }
    const fx = {
      log: path.join(dir, 'gh.log'),
      routes: [
        ['workflows/image.yml/runs', { workflow_runs: [d1] }],
        ['workflows/cd-deploy.yml/runs?created', { total_count: 0, workflow_runs: [] }],
        ...history,
        ['deployments/5/statuses', [{ state: 'success' }]],
        ['deployments?environment', [record]],
        ['workflows/cd-live-revision.yml/runs', { workflow_runs: [] }],
      ],
      artifacts,
    }
    writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
    return dir
  }
  const live = (dir: string) =>
    run(dir, ['live'], { FAKE_NOW: String(SLOT + 30 * MIN), FAKE_HEALTHZ: JSON.stringify({ ok: true, revision: A }) })
  const fullPage = Array.from({ length: 100 }, (_, i) => oldRun(1000 - i))
  const PAGE = 'workflows/cd-deploy.yml/runs?per_page=100&page='

  it(
    'RC-147 reads a D2 history page over 1 MiB to the end (live check)',
    () => {
      expect(JSON.stringify({ workflow_runs: fullPage }).length).toBeGreaterThan(1024 * 1024)
      const r = live(
        historyBox([
          [`${PAGE}1`, { workflow_runs: fullPage }],
          [`${PAGE}2`, { workflow_runs: [] }],
        ]),
      )
      expect(r.status, r.stdout + r.stderr).toBe(0)
      expect(r.stdout).toContain(`cd-watch live: ok: live ${A.slice(0, 7)} is the last successful D2`)
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-147 reads a D2 history page over 1 MiB through the freshness watcher, and sends no dispatch for a deployed slot',
    () => {
      const dir = historyBox([
        [`${PAGE}1`, { workflow_runs: fullPage }],
        [`${PAGE}2`, { workflow_runs: [] }],
      ])
      const r = run(dir, ['freshness'], { FAKE_NOW: String(SLOT + 30 * MIN), FAKE_HEALTHZ: '{}' })
      expect(r.status, r.stdout + r.stderr).toBe(0)
      expect(r.stdout).toContain(`candidate ${A.slice(0, 7)} is already deployed`)
      expect(r.stdout).not.toContain('cd-watch failed')
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-147 keeps paginating: a confirmed deploy on page 2, behind a full page 1, is still found',
    () => {
      const late = path.join(box(), 'late.json')
      writeFileSync(
        late,
        JSON.stringify({
          schema: 1,
          outcome: 'confirmed',
          candidate_sha: B,
          times: { confirmed: { utc: iso(RECORD_AT + 10 * MIN) } },
        }),
      )
      const page1 = fullPage.map((x) => ({ ...x, updated_at: iso(RECORD_AT + 60 * MIN) }))
      // Page 1's runs ended after the record, so each one's evidence is read (99 reads, under the 100-read scan limit).
      const skipped = path.join(path.dirname(late), 'skipped.json')
      writeFileSync(skipped, JSON.stringify({ schema: 1, outcome: 'not_deployed', skip_reason: 'current' }))
      const artifacts: Record<string, { from: string; as: string }> = {}
      for (const x of page1.slice(0, 99))
        artifacts[`${x.id}:deploy-evidence`] = { from: skipped, as: 'deploy-evidence.json' }
      artifacts['7:deploy-evidence'] = { from: late, as: 'deploy-evidence.json' }
      const lateRun = { ...oldRun(7), created_at: iso(RECORD_AT - 60 * MIN), updated_at: iso(RECORD_AT + 15 * MIN) }
      const r = live(
        historyBox(
          [
            [`${PAGE}1`, { workflow_runs: page1.slice(0, 99) }],
            [`${PAGE}2`, { workflow_runs: [lateRun] }],
            [`${PAGE}3`, { workflow_runs: [] }],
          ],
          artifacts,
        ),
      )
      // The late confirmation of B has no record: the history is unknown and the live check fails visibly.
      expect(r.status).toBe(1)
      expect(r.stdout).toContain(`D2 run 7 confirmed ${B.slice(0, 7)}`)
      expect(r.stdout).toContain('its record write failed')
    },
    CLI_TIMEOUT,
  )

  it.each([
    ['empty stderr', { code: 1 }, /failed: exit 1; no stderr/],
    ['a signal', { signal: 'SIGTERM' }, /failed: killed by SIGTERM; no stderr/],
    [
      'HTTP 403',
      { code: 1, stderr: 'gh: Resource not accessible by integration (HTTP 403)\n' },
      /exit 1; stderr: gh: Resource not accessible by integration \(HTTP 403\)/,
    ],
  ])(
    'RC-147 an unreadable D2 history (%s) fails the freshness run with an actionable reason and sends no dispatch',
    (_name, fail, reason) => {
      const dir = historyBox([[PAGE, { $fail: fail }]])
      const r = run(dir, ['freshness'], { FAKE_NOW: String(SLOT + 100 * MIN), FAKE_HEALTHZ: '{}' })
      expect(r.status).toBe(1)
      expect(r.stdout).toContain(`::error::cd-watch failed: gh api repos/o/r/actions/${PAGE}1`)
      expect(r.stdout).toMatch(reason)
      expect(() => readFileSync(path.join(dir, 'gh.log'), 'utf8')).toThrow() // no write of any kind went out
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-147 redacts credentials gh echoes in its stderr',
    () => {
      const token = `ghp_${'Z'.repeat(36)}`
      const stderr = `Authorization: Bearer ${token}\ngithub_pat_${'Y'.repeat(30)} https://u:${token}@api.github.com (HTTP 401)`
      const r = live(historyBox([[PAGE, { $fail: { code: 1, stderr } }]]))
      expect(r.status).toBe(1)
      expect(r.stdout).toContain('(HTTP 401)')
      expect(r.stdout).not.toContain('ZZZZ')
      expect(r.stdout).not.toContain('YYYY')
      expect(r.stdout).toContain('[redacted]')
    },
    CLI_TIMEOUT,
  )

  // RC-148: the advisory alarm switch DOOP_CD_WATCH_ALARM through the real CLIs, with the job summary they write.
  function switchRun(cmd: 'freshness' | 'live', value: string | undefined, setup?: (dir: string) => void) {
    const dir = box()
    const evidenceFile = fixture(dir, { liveRunId: 777, liveAttempt: 1, slotSkip: 'current' })
    setup?.(dir)
    const summary = path.join(dir, 'summary.md')
    const env: Record<string, string> = {
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      FAKE_NOW: String(cmd === 'live' ? SLOT + 30 * MIN : SLOT + 100 * MIN),
      // A /healthz behind nothing (B is not on the history): the live check fails.
      FAKE_HEALTHZ: JSON.stringify({ ok: true, revision: B }),
      ...(cmd === 'live' ? { LIVE_EVIDENCE_OUT: evidenceFile, GITHUB_RUN_ID: '778', GITHUB_RUN_ATTEMPT: '1' } : {}),
    }
    if (value !== undefined) env.DOOP_CD_WATCH_ALARM = value
    if (cmd === 'freshness') {
      // No live evidence: the quiet slot alarms at +100 min.
      const fx = JSON.parse(readFileSync(path.join(dir, 'fixture.json'), 'utf8'))
      delete fx.artifacts['777:live-evidence']
      writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
    }
    const r = run(dir, [cmd], env)
    const read = (f: string) => {
      try {
        return readFileSync(path.join(dir, f), 'utf8')
      } catch {
        return ''
      }
    }
    return { ...r, summary: read('summary.md'), log: read('gh.log'), evidence: read('live-evidence.json') }
  }

  it.each([
    ['unset', undefined, 'on (DOOP_CD_WATCH_ALARM is unset)'],
    ['on', 'on', 'on (DOOP_CD_WATCH_ALARM=on)'],
    ['upper case', 'OFF', 'is not on or off'],
    ['padded', ' off', 'is not on or off'],
    ['a word', 'false', 'is not on or off'],
  ])(
    'RC-148 freshness: the alarm stays on and fails the run when the switch is %s',
    (_name, value, state) => {
      const r = switchRun('freshness', value)
      expect(r.status, r.stdout + r.stderr).toBe(1)
      expect(r.stdout).toContain('::error::D2 is overdue')
      expect(r.summary).toContain('### CD freshness watch')
      expect(r.summary).toContain(state)
      expect(r.summary).toContain('alarm raised: the run fails')
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-148 freshness: DOOP_CD_WATCH_ALARM=off turns the alarm into a warning and a green run, and says so',
    () => {
      const r = switchRun('freshness', 'off')
      expect(r.status, r.stdout + r.stderr).toBe(0)
      expect(r.stdout).toContain('cd-watch freshness: alarm:')
      expect(r.stdout).toContain('::warning::D2 is overdue')
      expect(r.stdout).not.toContain('::error::')
      expect(r.summary).toMatch(/- trigger: workflow_dispatch\n- train: on \(DOOP_DEPLOY_TRAIN\)\n- alarm: off/)
      expect(r.summary).toContain('alarm raised: warning only, the run stays green')
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-148 freshness: the switch never stops the one backup dispatch of a missed slot',
    () => {
      // B landed and was built before the slot, D2 confirmed only A, and no D2 run exists since the slot: at +100 min
      // the watch alarms and dispatches.
      const missed = (dir: string) => {
        const fx = JSON.parse(readFileSync(path.join(dir, 'fixture.json'), 'utf8'))
        const b = {
          id: 2,
          head_sha: B,
          event: 'push',
          conclusion: 'success',
          created_at: iso(SLOT - 2 * 60 * MIN),
          updated_at: iso(SLOT - 60 * MIN),
        }
        fx.routes[0][1].workflow_runs.unshift(b)
        fx.routes[1][1] = { total_count: 0, workflow_runs: [] }
        writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
      }
      for (const value of ['on', 'off']) {
        const r = switchRun('freshness', value, missed)
        expect(r.stdout, value).toContain('sent one schedule_backup dispatch of cd-deploy.yml')
        expect(r.log, value).toMatch(/cd-deploy\.yml\/dispatches .*inputs\[schedule_backup\]=true/)
        expect(r.summary, value).toContain('backup dispatch: sent')
        expect(r.status, value).toBe(value === 'on' ? 1 : 0)
      }
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-148 freshness: a failed backup dispatch fails the run and the summary says so, with the switch on or off',
    () => {
      for (const value of ['on', 'off']) {
        const r = switchRun('freshness', value, (dir) => {
          const fx = JSON.parse(readFileSync(path.join(dir, 'fixture.json'), 'utf8'))
          fx.routes[0][1].workflow_runs.unshift({
            id: 2,
            head_sha: B,
            event: 'push',
            conclusion: 'success',
            created_at: iso(SLOT - 2 * 60 * MIN),
            updated_at: iso(SLOT - 60 * MIN),
          })
          fx.routes[1][1] = { total_count: 0, workflow_runs: [] }
          fx.failWrites = true
          writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
        })
        expect(r.status, value).toBe(1)
        expect(r.stdout, value).not.toContain('sent one schedule_backup dispatch')
        expect(r.summary, value).toMatch(/- result: dispatch: [^\n]*\n- backup dispatch: failed: [^\n]*HTTP 403/)
        expect(r.summary, value).toMatch(/- result: error: /)
      }
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-148 freshness: an Image API failure still leaves the states and the reason in the summary',
    () => {
      const r = switchRun('freshness', 'off', (dir) => {
        const fx = JSON.parse(readFileSync(path.join(dir, 'fixture.json'), 'utf8'))
        fx.routes[0][1] = { $fail: { code: 1, stderr: 'HTTP 502: Bad Gateway' } }
        writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
      })
      expect(r.status, r.stdout + r.stderr).toBe(1)
      expect(r.summary).toMatch(/^### CD freshness watch\n\n- trigger: workflow_dispatch\n- train: on/)
      expect(r.summary).toContain('- alarm: off (DOOP_CD_WATCH_ALARM=off)')
      expect(r.summary).toMatch(/- result: error: [^\n]*HTTP 502/)
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-148 freshness: an unreadable history fails the run even with the switch off',
    () => {
      const r = switchRun('freshness', 'off', (dir) => {
        const fx = JSON.parse(readFileSync(path.join(dir, 'fixture.json'), 'utf8'))
        fx.routes = fx.routes.map(([k, v]: [string, unknown]) =>
          k === 'deployments?environment' ? [k, { $fail: { code: 1, stderr: 'HTTP 502' } }] : [k, v],
        )
        writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx))
      })
      expect(r.status, r.stdout + r.stderr).toBe(1)
      expect(r.stdout).toContain('::error::')
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-148 live: the switch decides fail or warning, and the evidence is written either way',
    () => {
      const on = switchRun('live', undefined)
      expect(on.status, on.stdout + on.stderr).toBe(1)
      expect(on.stdout).toContain('::error::C00 live revision check failed')
      expect(on.summary).toContain('### CD live revision')
      expect(on.evidence).toContain('"run_id": 778')
      const off = switchRun('live', 'off')
      expect(off.status, off.stdout + off.stderr).toBe(0)
      expect(off.stdout).toContain('::warning::C00 live revision check failed')
      expect(off.summary).toContain('alarm raised: warning only, the run stays green')
      expect(off.evidence).toContain('"run_id": 778')
    },
    CLI_TIMEOUT,
  )

  it(
    'RC-148 freshness: with the train off the summary still shows every state',
    () => {
      const dir = box()
      fixture(dir, { liveRunId: 777, liveAttempt: 1, slotSkip: 'current' })
      const summary = path.join(dir, 'summary.md')
      const r = run(dir, ['freshness'], {
        DOOP_DEPLOY_TRAIN: '',
        GITHUB_STEP_SUMMARY: summary,
        GITHUB_EVENT_NAME: 'schedule',
        FAKE_NOW: String(SLOT),
        FAKE_HEALTHZ: '{}',
      })
      expect(r.status).toBe(0)
      expect(readFileSync(summary, 'utf8')).toMatch(
        /trigger: schedule\n- train: off[\s\S]*alarm: on[\s\S]*nothing is due/,
      )
    },
    CLI_TIMEOUT,
  )
})

describe('ghFailure: why a gh call failed, for the run log (RC-147)', () => {
  const { ghFailure, GH_MAX_BUFFER } = watch as {
    ghFailure: (args: string[], r: Record<string, unknown>, maxBuffer?: number) => string
    GH_MAX_BUFFER: number
  }
  const args = ['api', 'repos/o/r/actions/workflows/cd-deploy.yml/runs?per_page=100&page=1', '--jq', '{x: 1}']

  it('names an output over the bound (ENOBUFS kills gh with a signal and no stderr), not an empty reason', () => {
    const r = {
      error: Object.assign(new Error('spawnSync gh ENOBUFS'), { code: 'ENOBUFS' }),
      status: null,
      signal: 'SIGTERM',
      stderr: '',
    }
    expect(ghFailure(args, r)).toBe(
      `gh api repos/o/r/actions/workflows/cd-deploy.yml/runs?per_page=100&page=1 failed: output over the ${GH_MAX_BUFFER} byte limit; no stderr`,
    )
  })
  it('bounds the buffer explicitly, well above one page of 100 unprojected runs', () => {
    expect(GH_MAX_BUFFER).toBeGreaterThan(16 * 1024 * 1024)
  })
  it('names a gh that could not start', () => {
    const r = {
      error: Object.assign(new Error('spawnSync gh ENOENT'), { code: 'ENOENT' }),
      status: null,
      signal: null,
      stderr: undefined,
    }
    expect(ghFailure(['api', 'x'], r)).toBe('gh api x failed: could not run (ENOENT); no stderr')
  })
  it('keeps only the tail of a long stderr', () => {
    const msg = ghFailure(['api', 'x'], { status: 1, signal: null, stderr: `${'a'.repeat(5000)}HTTP 502` })
    expect(msg.endsWith('HTTP 502')).toBe(true)
    expect(msg.length).toBeLessThan(700)
  })
})

describe('alarmSwitch: the advisory switch DOOP_CD_WATCH_ALARM (RC-148)', () => {
  it.each([
    [undefined, true],
    ['', true],
    ['on', true],
    ['off', false],
    ['Off', true],
    ['off ', true],
    ['0', true],
    ['disabled', true],
  ])('%j -> on=%s; only the exact value `off` turns the alarm off', (value, on) => {
    expect(watch.alarmSwitch(value).on).toBe(on)
  })

  it('names an invalid value, cut short, so the summary shows why the alarm stayed on', () => {
    expect(watch.alarmSwitch('x'.repeat(50)).state).toBe(
      `on (DOOP_CD_WATCH_ALARM="${'x'.repeat(20)}" is not on or off)`,
    )
  })
})

describe('summaryLines: one bullet per state, safe for the job summary (RC-148)', () => {
  it('puts the title first and keeps every bullet on one bounded line', () => {
    const out = watch.summaryLines(['a', 'b\nc', 'x'.repeat(500)], 'T')
    const lines = out.trimEnd().split('\n')
    expect(lines.slice(0, 4)).toEqual(['### T', '', '- a', '- b c'])
    expect(lines[4]).toBe(`- ${'x'.repeat(400)}`)
    expect(watch.summaryLines(['z'])).toBe('- z\n')
  })
})

describe('hosted C00 observations', () => {
  const now = Date.parse('2027-01-02T08:00:00Z')
  const observedAt = now - 60_000
  const deployed = { state: 'known', sha: B, confirmedAt: now - 120_000 }
  const isAncestor = async (sha: string) => sha === A

  it('refuses missing and stale observations', () => {
    expect(liveObservationError(null, now)).toMatch(/no C00 observation/)
    const stale = liveEvidence({ body: { ok: true, revision: A }, observedMs: now - 13 * 3600_000 })
    expect(liveObservationError(stale, now)).toMatch(/stale/)
  })

  it('fails an unhealthy observation and detects a healthy behind revision', async () => {
    expect((await liveVerdict({ body: { ok: false }, deployed, isAncestor, observedAt })).ok).toBe(false)
    expect((await liveVerdict({ body: { ok: true, revision: A }, deployed, isAncestor, observedAt })).reason).toMatch(
      /is behind/,
    )
  })

  it('does not compare an observation taken before D2 confirmed', async () => {
    const body = { ok: true, revision: A }
    expect((await liveVerdict({ body, deployed, isAncestor, observedAt: now - 180_000 })).ok).toBe(true)
    expect(liveObservationError(liveEvidence({ body, observedMs: observedAt }), now)).toBeNull()
  })
})

it('ignores an unfinished D2 run only after the observation is the sole remaining job', () => {
  const evidence = { name: 'evidence', status: 'completed' }
  const observation = { name: 'observe-live', status: 'queued' }
  expect(onlyLiveObservationPending([evidence, observation])).toBe(true)
  expect(onlyLiveObservationPending([observation])).toBe(false)
  expect(onlyLiveObservationPending([evidence, observation, { name: 'rollback', status: 'in_progress' }])).toBe(false)
})
