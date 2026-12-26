import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs without types
import { recordLive } from '../scripts/deploy-live-record.mjs'

/* RC-732: Multica releases a held issue only on a successful deployment in environment `live`, so the record must name
   what C00 serves now, not what an old run once proved. */
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const at = (minute: number) => new Date(Date.UTC(2026, 11, 26, 8, minute)).toISOString()

type Job = {
  name: string
  conclusion: string | null
  completed_at: string | null
  steps: { name: string; conclusion: string | null; completed_at?: string }[]
}
const job = (name: string, minute: number, step?: string, conclusion = 'success'): Job => ({
  name,
  conclusion,
  completed_at: at(minute),
  steps: step ? [{ name: step, conclusion, completed_at: at(minute) }] : [],
})
// Run 100 confirmed A at minute 20.
const RUN_100 = [job('deploy', 1, 'Apply'), job('readback-confirm', 20)]
const confirmedA = { outcome: 'confirmed', candidate_sha: A, predecessor_sha: B }

async function record(evidence: Record<string, unknown>, runs: Record<number, Job[]>, runId = '100') {
  const posts: string[] = []
  const out = await recordLive({
    evidence,
    runId,
    post: (sha: string) => void posts.push(sha),
    listRuns: async (page: number) =>
      page > 1 ? [] : Object.keys(runs).map((id) => ({ id: Number(id), created_at: at(0), updated_at: at(59) })),
    listJobs: async (id: number | string) => runs[Number(id)] ?? [],
  })
  return { out, posts }
}

describe('record-live: fresh proof', () => {
  it('records the candidate of a confirmed deploy', async () => {
    expect((await record(confirmedA, { 100: RUN_100 })).posts).toEqual([A])
  })

  it('records the predecessor of a successful rollback, whose job ends red', async () => {
    const jobs = [job('deploy', 1, 'Apply'), job('rollback', 5, 'Roll back by digest', 'failure')]
    const r = await record({ ...confirmedA, outcome: 'rolled_back' }, { 100: jobs })
    expect(r.posts).toEqual([B])
  })

  it('records when a newer run changed nothing: deploy skipped, or its Apply step skipped', async () => {
    const runs = {
      100: RUN_100,
      200: [job('deploy', 30, 'Apply', 'skipped')],
      300: [job('deploy', 40, undefined, 'skipped')],
    }
    expect((await record(confirmedA, runs)).posts).toEqual([A])
  })

  it.each([
    'failed',
    'failed_before_change',
    'not_deployed',
    'rollback_failed',
    'rollback_refused',
    'predecessor_running',
    'superseded',
  ])('records nothing when the outcome is %s', async (outcome) => {
    expect((await record({ ...confirmedA, outcome }, { 100: RUN_100 })).posts).toEqual([])
  })

  it('records nothing without a full SHA', async () => {
    expect((await record({ outcome: 'confirmed', candidate_sha: 'abc123' }, { 100: RUN_100 })).posts).toEqual([])
    expect((await record({ outcome: 'rolled_back', candidate_sha: A }, { 100: RUN_100 })).posts).toEqual([])
  })
})

describe('record-live: obsolete proof is refused', () => {
  it.each([
    ['a newer recovery deployed', [job('deploy', 30, 'Apply')]],
    ['a newer run rolled back', [job('rollback', 30, 'Roll back by digest', 'failure')]],
    [
      'a newer deploy is applying now',
      [{ name: 'deploy', conclusion: null, completed_at: null, steps: [{ name: 'Apply', conclusion: null }] }],
    ],
  ])('when %s: a rerun or late evidence job of the older run records nothing', async (_n, newer) => {
    const r = await record(confirmedA, { 200: newer, 100: RUN_100 })
    expect(r.posts).toEqual([])
    expect(r.out).toMatch(/::warning::.*D2 run 200/)
  })

  it('refuses the old evidence of a run that rolled back once a later run deployed', async () => {
    const runs = { 100: [job('rollback', 5, 'Roll back by digest', 'failure')], 200: [job('deploy', 30, 'Apply')] }
    expect((await record({ ...confirmedA, outcome: 'rolled_back' }, runs)).posts).toEqual([])
  })

  it('fails, recording nothing, when the age of the proof cannot be read', async () => {
    await expect(record(confirmedA, { 100: [job('deploy', 1, 'Apply')] })).rejects.toThrow(/how old the proof is/)
  })
})

describe('cd-watch record-live, the command D2 runs', () => {
  const CLI = path.resolve(import.meta.dirname, '../scripts/cd-watch.mjs')

  // A stub gh: D2 runs and their jobs come from `runs`; every POST body is kept.
  function cli(runs: Record<number, Job[]>) {
    const dir = mkdtempSync(path.join(tmpdir(), 'record-live-'))
    try {
      const posted = path.join(dir, 'posted')
      const list = Object.keys(runs).map((id) => ({ id: Number(id), created_at: at(0), updated_at: at(59) }))
      writeFileSync(
        path.join(dir, 'gh'),
        `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const route = args.find((a) => a.startsWith('repos/'))
if (args.includes('--input')) {
  fs.appendFileSync(${JSON.stringify(posted)}, fs.readFileSync(0, 'utf8') + '\\n')
  console.log('{"id":7}')
} else if (args.some((a) => a.startsWith('state='))) {
  fs.appendFileSync(${JSON.stringify(posted)}, args.join(' ') + '\\n')
} else if (route.includes('/jobs?')) {
  console.log(JSON.stringify({ jobs: ${JSON.stringify(runs)}[route.match(/runs\\/(\\d+)/)[1]] }))
} else {
  console.log(JSON.stringify({ workflow_runs: route.endsWith('&page=1') ? ${JSON.stringify(list)} : [] }))
}
`,
      )
      chmodSync(path.join(dir, 'gh'), 0o755)
      writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify(confirmedA))
      writeFileSync(posted, '')
      const r = spawnSync(process.execPath, [CLI, 'record-live', path.join(dir, 'evidence.json')], {
        encoding: 'utf8',
        env: { PATH: `${dir}:${path.dirname(process.execPath)}`, REPO: 'o/r', GITHUB_RUN_ID: '100' },
      })
      return { status: r.status, out: r.stdout + r.stderr, posted: readFileSync(posted, 'utf8') }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('records A while nothing changed C00 after its proof', () => {
    const r = cli({ 100: RUN_100 })
    expect(r.status, r.out).toBe(0)
    expect(r.posted).toContain(`"ref":"${A}"`)
    expect(r.posted).toContain('"environment":"live"')
    expect(r.posted).toContain('state=success')
  })

  it('A, then recovery to B, then a rerun of only the evidence job of A: writes nothing', () => {
    const r = cli({ 200: [job('deploy', 30, 'Apply')], 100: RUN_100 })
    expect(r.status, r.out).toBe(0)
    expect(r.posted).toBe('')
    expect(r.out).toContain('::warning::')
  })
})
