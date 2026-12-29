import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs without types
import { recordLive } from '../scripts/deploy-live-record.mjs'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const digest = 'sha256:' + 'd'.repeat(64)
const at = (minute: number) => new Date(Date.UTC(2026, 11, 28, 8, minute)).toISOString()
const job = (name: string, minute: number, step?: string, conclusion = 'success') => ({
  name,
  run_attempt: 1,
  started_at: at(minute - 1),
  completed_at: at(minute),
  conclusion,
  steps: step ? [{ name: step, conclusion, started_at: at(minute - 1), completed_at: at(minute) }] : [],
})
const deploy = { id: 100, status: 'completed', head_branch: 'cheese/main', created_at: at(0), updated_at: at(22) }
const recovery = { ...deploy, id: 200, created_at: at(30), updated_at: at(37) }
const confirmed = { schema: 1, run_id: '100', run_attempt: '1', outcome: 'confirmed', candidate_sha: A, digest }
const rollback = {
  schema: 1,
  run_id: '200',
  run_attempt: '1',
  outcome: 'rolled_back',
  predecessor_sha: B,
  predecessor_digest: digest,
}
const healthy = (revision: unknown, minute = 25) => ({
  schema: 1,
  revision,
  ok: true,
  observed_at: at(minute),
  run_id: 7,
  run_attempt: 1,
})
const fixture = () => {
  let published: string | null = null
  const posts: string[] = []
  const runs = [deploy]
  const jobs = {
    100: [job('deploy', 1, 'Apply'), job('readback-confirm', 20)],
    200: [job('deploy', 31, 'Apply'), { ...job('rollback', 36, 'Roll back by digest'), conclusion: 'failure' }],
  }
  const evidence = { 100: confirmed, 200: rollback }
  const opts = {
    observation: healthy(A),
    runId: '7',
    runAttempt: '1',
    now: Date.parse(at(29)),
    isOnMain: (sha: string) => [A, B].includes(sha),
    current: () => published,
    listRuns: (page: number) => (page === 1 ? runs : []),
    listJobs: (id: keyof typeof jobs) => jobs[id],
    readEvidence: (id: keyof typeof evidence) => evidence[id],
    post: (sha: string) => {
      published = sha
      posts.push(sha)
    },
  }
  return { opts, posts, runs, jobs, evidence }
}

describe('record-live reconciles healthy observations with trusted CD evidence', () => {
  it('records a confirmed deploy once across fresh scheduled reads', async () => {
    const { opts, posts } = fixture()
    await recordLive(opts)
    await recordLive({ ...opts, observation: healthy(A, 28) })
    expect(posts).toEqual([A])
  })

  it.each(['1', '2'])('treats copied D2 jobs as one mutation with evidence from attempt %s', async (attempt) => {
    const { opts, posts, jobs, evidence } = fixture()
    jobs[100].push(...jobs[100].map((entry) => ({ ...entry, run_attempt: 2 })))
    evidence[100] = { ...confirmed, run_attempt: attempt }
    await recordLive(opts)
    expect(posts).toEqual([A])
  })

  it('still refuses two distinct mutations with the same completion time', async () => {
    const { opts, posts, runs, jobs } = fixture()
    runs.unshift({ ...deploy, id: 200 })
    jobs[200] = jobs[100]
    await recordLive(opts)
    expect(posts).toEqual([])
  })

  it('corrects an A record on the next read when rollback landed in the read/write gap', async () => {
    const { opts, posts, runs } = fixture()
    await recordLive({
      ...opts,
      post: (sha: string) => {
        runs.unshift(recovery)
        opts.post(sha)
      },
    })
    expect(posts).toEqual([A])
    await recordLive({ ...opts, observation: healthy(B, 40), now: Date.parse(at(41)) })
    expect(posts).toEqual([A, B])
  })

  it.each([true, false])('refuses a rollback since the read or still running (completed=%s)', async (completed) => {
    const { opts, posts, runs } = fixture()
    runs.unshift({ ...recovery, status: completed ? 'completed' : 'in_progress' })
    await recordLive({ ...opts, now: Date.parse(at(38)) })
    expect(posts).toEqual([])
  })

  it('refuses while a deploy is queued and when an old run reruns an Apply after the read', async () => {
    const { opts, posts, runs, jobs } = fixture()
    runs.unshift({ ...recovery, status: 'queued' })
    await recordLive(opts)
    runs.shift()
    runs[0] = { ...deploy, updated_at: at(27) }
    jobs[100].push({ ...job('deploy', 26, 'Apply'), run_attempt: 2 })
    await recordLive(opts)
    expect(posts).toEqual([])
  })

  it.each(['failed', 'rollback_failed', 'superseded'])('does not post after %s', async (outcome) => {
    const { opts, posts, runs, evidence } = fixture()
    runs.unshift(recovery)
    evidence[200] = { ...rollback, outcome }
    await recordLive({ ...opts, observation: healthy(B, 40), now: Date.parse(at(41)) })
    expect(posts).toEqual([])
  })

  it('does not reuse confirmed A after a later unproven Apply, even when C00 reports A', async () => {
    const { opts, posts, runs, jobs } = fixture()
    runs.unshift(recovery)
    jobs[200] = [job('deploy', 31, 'Apply', 'failure')]
    await recordLive({ ...opts, observation: healthy(A, 40), now: Date.parse(at(41)) })
    expect(posts).toEqual([])
  })

  it('requires evidence from the same protected branch and mutation attempt', async () => {
    const { opts, posts, runs, evidence } = fixture()
    runs[0] = { ...deploy, head_branch: 'feature' }
    await recordLive(opts)
    runs[0] = deploy
    evidence[100] = { ...confirmed, run_attempt: '2' }
    await recordLive(opts)
    expect(posts).toEqual([])
  })

  it.each([null, 'abc123', A + '\n', [A], B])('refuses malformed or unproven input %j', async (revision) => {
    const { opts, posts } = fixture()
    await recordLive({ ...opts, observation: healthy(revision) })
    expect(posts).toEqual([])
  })

  it('rejects unhealthy, stale, previous-attempt and off-branch reports', async () => {
    const { opts, posts } = fixture()
    await recordLive({ ...opts, observation: { ...healthy(A), ok: false } })
    await recordLive({ ...opts, now: Date.parse(at(45)) })
    await recordLive({ ...opts, runAttempt: '2' })
    await recordLive({ ...opts, isOnMain: () => false })
    expect(posts).toEqual([])
  })

  it('fails closed when the history API cannot be read', async () => {
    const { opts, posts } = fixture()
    await expect(
      recordLive({
        ...opts,
        listRuns: () => {
          throw new Error('API unavailable')
        },
      }),
    ).rejects.toThrow('API unavailable')
    expect(posts).toEqual([])
  })
})
