import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs without types
import * as alarm from '../scripts/cd-alarm.mjs'
// @ts-expect-error plain .mjs without types
import { freshness } from '../scripts/cd-watch.mjs'

/* CHE-9959 (train S5, plan CHE-9850): one DM to Cheese per deploy incident. The body and the dedup key are pure
   functions; delivery is one POST of a decision card to the Multica server (the fork's notify-approval.sh route). */
const { incidentKey, dedupSha, incidentBody, slotIncident, preflightIncident, deliver } = alarm as {
  incidentKey: (i: Key) => string
  dedupSha: (i: Key & Record<string, unknown>) => string
  incidentBody: (
    i: Incident,
    cfg: Cfg,
  ) => { issue_id: string; for: string; candidate_sha: string; candidate_at: string; ask: Ask }
  slotIncident: (a: {
    out: unknown
    candidate: { sha: string } | null
    slotMs: number
    runUrl: string
  }) => Incident | null
  preflightIncident: (a: {
    run: Record<string, unknown>
    jobs: Array<{ name: string; conclusion: string }>
  }) => Incident | null
  deliver: (a: {
    incident: Incident
    env: Record<string, string | undefined>
    fetchImpl: typeof fetch
    nowMs?: number
  }) => Promise<string>
}
type Key = { kind: string; ref: string; step: string }
type Incident = {
  kind: string
  ref: string
  step: string
  owner: string
  behind: string
  next: string
  run_url: string
}
type Ask = {
  context_eli10: string
  agent_did: string
  decision: string
  options: Array<{ label: string; what_happens: string }>
  recommended_option: string
  source_issue_id: string
  source_comment_id: string
}
type Cfg = { issue: string; member: string; comment: string }

const SHA = 'a'.repeat(40)
const incident: Incident = {
  kind: 'slot-late',
  ref: SHA,
  step: 'D1',
  owner: 'PR author',
  behind: 'candidate aaaaaaa is ahead of the last successful D2 bbbbbbb, 95 min after the slot (limit 90)',
  next: 'Fix the D1 image build, then let the next slot deploy.',
  run_url: 'https://github.com/cheese-work/doop/actions/runs/1',
}
const cfg: Cfg = { issue: 'issue-1', member: 'member-1', comment: 'comment-1' }
const env = {
  MULTICA_SERVER_URL: 'https://multica.test/',
  MULTICA_TOKEN: 'mul_secret',
  MULTICA_WORKSPACE_ID: 'ws-1',
  CD_ALARM_ISSUE: 'issue-1',
  CD_ALARM_MEMBER_ID: 'member-1',
  CD_ALARM_SOURCE_COMMENT: 'comment-1',
}

describe('dedup key (kind, SHA or PR, step)', () => {
  it('joins the three parts and is the same for the same incident', () => {
    expect(incidentKey(incident)).toBe(`slot-late:${SHA}:D1`)
    expect(dedupSha({ ...incident, owner: 'x', behind: 'later text' })).toBe(dedupSha(incident))
  })
  it('differs when the kind, the SHA or PR, or the step differs', () => {
    const k = dedupSha(incident)
    expect(dedupSha({ ...incident, kind: 'preflight-red' })).not.toBe(k)
    expect(dedupSha({ ...incident, ref: 'pr:12' })).not.toBe(k)
    expect(dedupSha({ ...incident, step: 'marker' })).not.toBe(k)
  })
  it('is 40 hex digits: the shape the server takes as a candidate SHA', () => {
    expect(dedupSha(incident)).toMatch(/^[0-9a-f]{40}$/)
  })
})

describe('incidentBody', () => {
  const body = incidentBody(incident, cfg)
  it('names what is behind, the failing step, the owner and the next action', () => {
    const text = JSON.stringify(body.ask)
    for (const part of [incident.behind, incident.step, incident.owner, incident.next, incident.run_url]) {
      expect(text).toContain(part)
    }
  })
  it('is a decision card for Cheese anchored on the alarm issue, recommended option first', () => {
    expect(body.issue_id).toBe('issue-1')
    expect(body.for).toBe('member-1')
    expect(body.candidate_sha).toBe(dedupSha(incident))
    expect(body.ask.source_issue_id).toBe('issue-1')
    expect(body.ask.source_comment_id).toBe('comment-1')
    expect(body.ask.options[0]?.label).toBe(body.ask.recommended_option)
    expect(body.ask.options.length).toBeGreaterThanOrEqual(2)
  })
})

describe('slotIncident (S2 alarm → incident)', () => {
  const now = Date.parse('2026-12-02T00:00:00Z')
  const late = freshness({
    trainOn: true,
    nowMs: Date.UTC(2026, 11, 2, 7, 17) + 95 * 60_000,
    candidate: { sha: SHA, createdMs: 0 },
    deployed: { state: 'known', sha: 'b'.repeat(40) },
    d2RunsSinceSlot: 1,
    head: { conclusion: 'failure', attempt: 2 },
  })
  it('turns an alarm into one incident carrying the diagnosis step and owner', () => {
    const i = slotIncident({ out: late, candidate: { sha: SHA }, slotMs: now, runUrl: 'u' })
    expect(i).toMatchObject({ kind: 'slot-late', ref: SHA, step: 'D1', owner: 'PR author', run_url: 'u' })
    expect(i?.behind).toContain('ahead of the last successful D2')
    expect(i?.next).toMatch(/D1/)
  })
  it('is null when nothing is overdue, or when there is no alarm', () => {
    expect(
      slotIncident({ out: { alarm: false, reason: 'ok' }, candidate: { sha: SHA }, slotMs: now, runUrl: 'u' }),
    ).toBeNull()
  })
  it('falls back to step D2 and owner CD lane with no diagnosis, and ref "none" with no candidate', () => {
    const i = slotIncident({ out: { alarm: true, reason: 'x' }, candidate: null, slotMs: now, runUrl: 'u' })
    expect(i).toMatchObject({ ref: 'none', step: 'D2', owner: 'CD lane' })
  })
})

describe('preflightIncident (S6 red → incident)', () => {
  const jobs = [
    { name: 'scope', conclusion: 'success' },
    { name: 'github', conclusion: 'failure' },
    { name: 'report', conclusion: 'failure' },
  ]
  it('keys a PR run by PR number and the first failed job', () => {
    const i = preflightIncident({
      run: { event: 'pull_request_target', head_sha: SHA, html_url: 'u', pull_requests: [{ number: 12 }] },
      jobs,
    })
    expect(i).toMatchObject({ kind: 'preflight-red', ref: 'pr:12', step: 'github', run_url: 'u' })
  })
  it('keys a scheduled run by the head SHA, and a C00 failure is owned by the runner owner', () => {
    const i = preflightIncident({
      run: { event: 'schedule', head_sha: SHA, html_url: 'u', pull_requests: [] },
      jobs: [{ name: 'c00', conclusion: 'failure' }],
    })
    expect(i).toMatchObject({ ref: SHA, step: 'c00', owner: 'c00-hermes-devops' })
  })
  it('is null when no job failed (a cancelled or skipped run is not an incident)', () => {
    expect(
      preflightIncident({
        run: { event: 'schedule', head_sha: SHA, pull_requests: [] },
        jobs: [{ name: 'scope', conclusion: 'cancelled' }],
      }),
    ).toBeNull()
  })
})

describe('deliver', () => {
  const reply = (status: number) => async () => new Response('{}', { status })
  const send = (fetchImpl: typeof fetch, e: Record<string, string | undefined> = env) =>
    deliver({ incident, env: e, fetchImpl, nowMs: 0 })

  it('POSTs one card to /api/decisions/ci with the token in a header, never in the body', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const out = await send((async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response('{}', { status: 201 })
    }) as unknown as typeof fetch)
    expect(out).toMatch(/delivered/)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://multica.test/api/decisions/ci')
    expect(calls[0]!.init.method).toBe('POST')
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer mul_secret')
    expect(headers['X-Workspace-ID']).toBe('ws-1')
    expect(String(calls[0]!.init.body)).not.toContain('mul_secret')
    expect(JSON.parse(String(calls[0]!.init.body)).candidate_sha).toBe(dedupSha(incident))
  })
  it('counts 200 (same incident again) and 409 (already carded, then superseded) as delivered once', async () => {
    expect(await send(reply(200) as unknown as typeof fetch)).toMatch(/already/)
    expect(await send(reply(409) as unknown as typeof fetch)).toMatch(/already/)
  })
  it('fails (job red) on a refusal, on a network error, and on a missing credential', async () => {
    await expect(send(reply(403) as unknown as typeof fetch)).rejects.toThrow(/403/)
    await expect(
      send((async () => {
        throw new Error('ECONNREFUSED')
      }) as unknown as typeof fetch),
    ).rejects.toThrow(/ECONNREFUSED/)
    await expect(send(reply(201) as unknown as typeof fetch, { ...env, MULTICA_TOKEN: undefined })).rejects.toThrow(
      /MULTICA_TOKEN/,
    )
  })
})

describe('cd-alarm.yml', () => {
  const f = '.github/workflows/cd-alarm.yml'
  const text = existsSync(f) ? readFileSync(f, 'utf8') : ''
  const body = text.replace(/^\s*#.*$/gm, '')
  it('runs after a red watcher or preflight run, from the default branch, in environment cd-alarm', () => {
    expect(text).toMatch(/^# ci-policy: class=scheduled$/m)
    expect(body).toMatch(
      /workflow_run:\s*\n\s*workflows: \['CD freshness watch', 'CD preflight'\]\s*\n\s*types: \[completed\]/,
    )
    expect(body).toMatch(/conclusion == 'failure'/)
    expect(body).toMatch(/environment: cd-alarm/)
  })
  it('reaches the tailnet-only Multica server from the X99 gate runner and checks out no head code', () => {
    expect(body).toMatch(/runs-on: \[self-hosted, Linux, X64, cheese-x99-gate\]/)
    expect(body).not.toMatch(/head_sha\s*\}\}\s*\n\s*(persist|fetch)/)
    expect(body).toMatch(/persist-credentials: false/)
    expect(body).not.toMatch(/ref: \$\{\{ github\.event\.workflow_run\.head/)
  })
  it('takes the token from the environment secret via env, never inline in a run body', () => {
    expect(body).toMatch(/MULTICA_TOKEN: \$\{\{ secrets\.CD_ALARM_MULTICA_TOKEN \}\}/)
    expect(body.split('\n').filter((l) => /run:/.test(l) && /secrets\./.test(l))).toEqual([])
  })
  it('is one DM per incident: a concurrency group on the failed run, never cancelled mid-send', () => {
    expect(body).toMatch(/concurrency:/)
    expect(body).toMatch(/cancel-in-progress: false/)
  })
})

describe('cd-freshness-watch.yml hands the incident to cd-alarm.yml', () => {
  const body = readFileSync('.github/workflows/cd-freshness-watch.yml', 'utf8').replace(/^\s*#.*$/gm, '')
  it('names the incident file and uploads it as artifact cd-incident when the run is red', () => {
    expect(body).toMatch(/CD_INCIDENT_OUT: \$\{\{ runner\.temp \}\}\/cd-incident\.json/)
    expect(body).toMatch(/if: \$\{\{ failure\(\) \}\}/)
    expect(body).toMatch(/name: cd-incident/)
  })
  it('has no secret and stays on the hosted runner (the DM job, not the watcher, holds the credential)', () => {
    expect(body).not.toMatch(/secrets\.|self-hosted/)
  })
})
