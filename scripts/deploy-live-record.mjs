// RC-732: the X99 health check is a claim. Only protected D2 history can
// corroborate it, and the hosted writer must see no intervening apply/rollback.
const SHA40 = /^[0-9a-f]{40}$/
const DIGEST = /^sha256:[0-9a-f]{64}$/
const CHANGE_STEP = { deploy: 'Apply', rollback: 'Roll back by digest' }
const MAX_OBSERVATION_AGE = 10 * 60 * 1000
// GitHub bounds a workflow run (including waiting) to 35 days and reruns to 30.
const MAX_D2_AGE = 35 * 24 * 60 * 60 * 1000
const MAX_PAGES = 10

async function latestChange({ listRuns, listJobs, observedAt }) {
  let latest = null
  for (let page = 1; page <= MAX_PAGES; page++) {
    const runs = await listRuns(page)
    if (runs.length === 0) return { latest }
    for (const run of runs) {
      const created = Date.parse(run.created_at)
      const updated = Date.parse(run.updated_at)
      if (!Number.isFinite(created) || !Number.isFinite(updated)) throw new Error('invalid D2 run timestamps')
      if (run.status !== 'completed') return { reason: `D2 run ${run.id} is ${run.status}` }
      if (latest && created < latest.time - MAX_D2_AGE) return { latest }
      if (latest && updated < latest.time) continue

      const jobs = await listJobs(run.id)
      for (const job of jobs) {
        if (!Object.hasOwn(CHANGE_STEP, job.name) || job.conclusion === 'skipped') continue
        const finished = Date.parse(job.completed_at)
        if (!(finished < observedAt)) return { reason: `D2 ${job.name} job in run ${run.id} overlaps the read` }
        const step = job.steps.find((candidate) => candidate.name === CHANGE_STEP[job.name])
        if (!step || step.conclusion === 'skipped') continue
        const time = Date.parse(step.completed_at)
        if (!(time < observedAt)) return { reason: `D2 ${step.name} in run ${run.id} overlaps the read` }
        if (time === latest?.time) {
          // GitHub can copy successful jobs into a partial rerun with unchanged execution times.
          const copied =
            run.id === latest.run.id &&
            job.name === latest.job.name &&
            job.started_at &&
            job.started_at === latest.job.started_at &&
            job.completed_at === latest.job.completed_at &&
            step.started_at &&
            step.started_at === latest.step.started_at &&
            step.conclusion === latest.step.conclusion
          if (!copied) return { reason: 'two D2 changes have the same completion time' }
          latest.attempts.add(String(job.run_attempt))
        } else if (!latest || time > latest.time) {
          latest = { run, jobs, job, step, time, attempts: new Set([String(job.run_attempt)]) }
        }
      }
    }
  }
  throw new Error('D2 history scan reached its page limit')
}

function provenSha(evidence, { run, jobs, job, step, time, attempts }, observedAt) {
  if (
    evidence?.schema !== 1 ||
    evidence.run_id !== String(run.id) ||
    !attempts.has(evidence.run_attempt) ||
    step.conclusion !== 'success'
  )
    return null
  if (job.name === 'rollback') {
    return evidence.outcome === 'rolled_back' && DIGEST.test(evidence.predecessor_digest ?? '')
      ? evidence.predecessor_sha
      : null
  }
  const confirmed = jobs.some((proof) => {
    const finished = Date.parse(proof.completed_at)
    return (
      proof.name === 'readback-confirm' &&
      proof.conclusion === 'success' &&
      String(proof.run_attempt) === evidence.run_attempt &&
      finished >= time &&
      finished < observedAt
    )
  })
  return confirmed && evidence.outcome === 'confirmed' && DIGEST.test(evidence.digest ?? '')
    ? evidence.candidate_sha
    : null
}

export async function recordLive({
  observation,
  runId,
  runAttempt,
  now,
  isOnMain,
  current,
  listRuns,
  listJobs,
  readEvidence,
  post,
}) {
  const observedAt = Date.parse(observation?.observed_at)
  const sha = observation?.revision
  const skip = (reason) => `cd-watch record-live: nothing recorded, ${reason}`
  if (
    observation?.schema !== 1 ||
    observation.ok !== true ||
    observation.run_id !== Number(runId) ||
    observation.run_attempt !== Number(runAttempt) ||
    typeof sha !== 'string' ||
    !SHA40.test(sha) ||
    !(now >= observedAt && now - observedAt <= MAX_OBSERVATION_AGE)
  )
    return skip('no fresh healthy full SHA from this run attempt')
  if (!(await isOnMain(sha))) return skip('observed SHA is outside cheese/main')
  if ((await current()) === sha) return skip('live SHA is unchanged')

  const { latest, reason } = await latestChange({ listRuns, listJobs, observedAt })
  if (reason) return skip(reason)
  if (!latest || latest.run.head_branch !== 'cheese/main')
    return skip('no protected D2 change corroborates the live SHA')
  if (provenSha(await readEvidence(latest.run.id), latest, observedAt) !== sha) {
    return skip(`D2 run ${latest.run.id} did not prove the observed SHA`)
  }
  await post(sha, `doop: serving on C00 after D2 run ${latest.run.id}`)
  return `cd-watch record-live: recorded ${sha.slice(0, 7)} as a live deployment`
}
