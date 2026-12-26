// RC-732: the `live` deployment Multica releases held issues on. Run by `cd-watch.mjs record-live` in D2's evidence job.
// Evidence outlives what it proved: a rerun of the evidence job reuses the old results, and a hosted job can finish
// after a newer recovery. So nothing is recorded once a later step of any D2 run could have changed what C00 serves.

const SHA40 = /^[0-9a-f]{40}$/
// The job that proved what C00 serves, per outcome, and the steps that can change it.
const PROOF_JOB = { confirmed: 'readback-confirm', rolled_back: 'rollback' }
export const CHANGE_STEP = { deploy: 'Apply', rollback: 'Roll back by digest' }
// GitHub refuses a rerun 30 days after a run was created, so an older run can no longer change anything.
const RERUN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
const MAX_PAGES = 10

/** The SHA this run proved C00 serves: the candidate once confirmed, the predecessor once a rollback read it back. */
export function liveSha(evidence) {
  const sha = { confirmed: evidence?.candidate_sha, rolled_back: evidence?.predecessor_sha }[evidence?.outcome]
  return SHA40.test(sha ?? '') ? sha : null
}

// When this run's proof job finished, the newest attempt that ran it. A rerun of other jobs keeps that time.
function provedAt(jobs, outcome) {
  const times = jobs
    .filter((j) => j.name === PROOF_JOB[outcome] && j.conclusion !== 'skipped')
    .map((j) => Date.parse(j.completed_at ?? ''))
    .filter(Number.isFinite)
  if (!times.length) throw new Error(`no finished ${PROOF_JOB[outcome]} job: cannot tell how old the proof is`)
  return Math.max(...times)
}

// The job of `jobs` whose change step ran, or is still to finish, after `since`.
const changedAfter = (jobs, since) =>
  jobs.find((job) =>
    job.steps?.some(
      (s) =>
        s.name === CHANGE_STEP[job.name] && s.conclusion !== 'skipped' && !(Date.parse(s.completed_at ?? '') <= since),
    ),
  )

/**
 * Why the proof is obsolete, or null while it still holds. `listRuns(page)` gives D2 runs newest created first, an empty
 * page at the end; `listJobs(id)` the jobs of every attempt. A history that cannot be read throws.
 */
export async function staleReason({ outcome, runId, listRuns, listJobs }) {
  const since = provedAt(await listJobs(runId), outcome)
  for (let page = 1; page <= MAX_PAGES; page++) {
    const runs = await listRuns(page)
    if (!runs.length) return null
    for (const run of runs) {
      if (Date.parse(run.created_at) < since - RERUN_WINDOW_MS) return null
      if (Date.parse(run.updated_at) < since) continue
      const job = changedAfter(await listJobs(run.id), since)
      if (job) return `the ${job.name} job of D2 run ${run.id} changed C00 after this run's proof`
    }
  }
  throw new Error(`more than ${MAX_PAGES} pages of D2 runs since the proof: cannot tell whether it still holds`)
}

/** Records the proven SHA with `post(sha, description)`, unless there is none or the proof is obsolete. */
export async function recordLive({ evidence, runId, post, listRuns, listJobs }) {
  const sha = liveSha(evidence)
  if (!sha) return 'cd-watch record-live: this run did not prove what C00 serves; nothing to record'
  const stale = await staleReason({ outcome: evidence.outcome, runId, listRuns, listJobs })
  if (stale) return `::warning::cd-watch record-live: nothing recorded, ${stale}`
  await post(sha, `doop: serving on C00 after D2 run ${runId} (${evidence.outcome})`)
  return `cd-watch record-live: recorded ${sha.slice(0, 7)} as a live deployment`
}
