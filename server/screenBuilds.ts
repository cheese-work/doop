/**
 * Screen build jobs (RC-503). A person asks for a commit of their canvas's repository to be built; the builder on
 * another machine polls for the job and reports how it ended. Its key opens these two calls and nothing else.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { nanoid } from 'nanoid'
import type { BuildJob, BuildState } from '../shared/mountApps.ts'
import { env } from './env.ts'

const MAX_PENDING = 10
const MAX_REMEMBERED = 100
/* past the builder's own 45 minute limit */
const REPORT_WITHIN_MS = 60 * 60_000
const TAKE_WITHIN_MS = 15 * 60_000

interface Job {
  id: string
  repo: string
  branch: string
  sha: string
  state: BuildState
  reason?: string
  updatedAt: number
}

export class BuildRefused extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// ponytail: the queue is in memory, so a restart drops it and a person clicks again; a table if that hurts
const jobs = new Map<string, Job>()
let builderSeenAt = 0

export const screenBuildsOn = (): boolean => env.DOOP_SCREEN_BUILDS && !!env.DOOP_BUILD_POLLER_KEY

const digest = (value: string) => createHash('sha256').update(value).digest()

/** Constant time, over digests so the key's length leaks nothing. */
export function isBuilderKey(authorization: string | undefined): boolean {
  const presented = /^Bearer (.+)$/.exec(authorization ?? '')?.[1]
  const key = env.DOOP_BUILD_POLLER_KEY
  return !!presented && !!key && timingSafeEqual(digest(presented), digest(key))
}

const pending = (job: Job) => job.state === 'queued' || job.state === 'building'

function end(job: Job, state: 'ready' | 'failed', reason?: string): void {
  Object.assign(job, { state, reason, updatedAt: Date.now() })
}

/** Deadlines are applied when somebody looks, so there is no timer to keep. */
function expire(): void {
  const now = Date.now()
  for (const job of jobs.values())
    if (job.state === 'building' && now - job.updatedAt > REPORT_WITHIN_MS)
      end(job, 'failed', 'The builder took this job and never reported back.')
  if ([...jobs.values()].some((job) => job.state === 'building')) return
  for (const job of jobs.values())
    if (job.state === 'queued' && now - Math.max(job.updatedAt, builderSeenAt) > TAKE_WITHIN_MS)
      end(job, 'failed', 'No builder took this job. It may not be running.')
}

const jobView = ({ branch, sha, state, reason, updatedAt }: Job): BuildJob => ({
  branch,
  sha,
  state,
  ...(reason && { reason }),
  updatedAt: new Date(updatedAt).toISOString(),
})

/** A later job for the same branch replaced what this one published, as after a branch is moved back. */
function superseded(job: Job): boolean {
  const sameBranch = [...jobs.values()].filter(
    (j) => j.repo.toLowerCase() === job.repo.toLowerCase() && j.branch === job.branch,
  )
  return sameBranch.at(-1) !== job
}

/**
 * One job per repository and commit: asking again answers the job there is. A failed one is queued anew, and so is
 * a finished one asked for under another branch or followed by another build of its branch, since the build is
 * published under its branch.
 */
export function requestBuild({ repo, branch, sha }: { repo: string; branch: string; sha: string }): BuildJob {
  expire()
  const key = `${repo.toLowerCase()}@${sha}`
  const known = jobs.get(key)
  if (known && (pending(known) || (known.state === 'ready' && known.branch === branch && !superseded(known))))
    return jobView(known)
  if ([...jobs.values()].filter(pending).length >= MAX_PENDING)
    throw new BuildRefused(429, 'too many builds are waiting; try again when one has finished')
  jobs.delete(key)
  for (const [old, job] of jobs) if (jobs.size >= MAX_REMEMBERED && !pending(job)) jobs.delete(old)
  const job: Job = { id: nanoid(), repo, branch, sha, state: 'queued', updatedAt: Date.now() }
  jobs.set(key, job)
  return jobView(job)
}

/** The newest job of one branch, the one whose build its frames show or will. */
export function latestBuild(repo: string, branch: string): BuildJob | undefined {
  return buildJobs(repo)
    .filter((job) => job.branch === branch)
    .at(-1)
}

export function buildJobs(repo: string): BuildJob[] {
  expire()
  return [...jobs.values()].filter((job) => job.repo.toLowerCase() === repo.toLowerCase()).map(jobView)
}

/** The oldest waiting job, now the builder's. */
export function takeBuild(): { id: string; repo: string; branch: string; sha: string } | null {
  expire()
  builderSeenAt = Date.now()
  const job = [...jobs.values()].find((j) => j.state === 'queued')
  if (!job) return null
  Object.assign(job, { state: 'building', updatedAt: Date.now() })
  const { id, repo, branch, sha } = job
  return { id, repo, branch, sha }
}

/** False for a job nobody is building: unknown, already ended, or past its deadline. */
export function reportBuild(id: string, state: 'ready' | 'failed', reason?: string): boolean {
  expire()
  builderSeenAt = Date.now()
  const job = [...jobs.values()].find((j) => j.id === id)
  if (job?.state !== 'building') return false
  end(job, state, state === 'failed' ? reason?.slice(0, 300) || 'The build failed.' : undefined)
  return true
}
