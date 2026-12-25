import { useEffect, useState } from 'react'
import type { BuildChoices, BuildJob, BuildStatus } from '../../shared/mountApps'
import { api, ApiError } from '../lib/api'
import { loadBuildStatus } from '../lib/mountedScreens'

interface BuildTarget {
  /** the value the picker's list holds: a branch name, or `pr:<number>` (git refs cannot contain `:`) */
  value: string
  label: string
  branch: string
  sha?: string
}

export interface RepoBuild {
  choices: BuildChoices
  targets: BuildTarget[]
  target: BuildTarget
  pick: (value: string) => void
  /** undefined while it is being read */
  status?: BuildStatus | null | 'unreadable'
  /** this server's job for the pick, while it says more than the published status */
  job?: BuildJob
  /** when the last job for the pick ended, so what is published can be read again */
  settled?: string
  build: () => void
  asking: boolean
  /** why the last request for this pick was not taken */
  refused?: string
}

const JOB_POLL_MS = 5_000

const pending = (job: BuildJob) => job.state === 'queued' || job.state === 'building'

const said = (e: unknown): string =>
  e instanceof ApiError && typeof e.body.error === 'string' ? e.body.error : String(e)

/** The server's build jobs, read again while one is waiting. */
function useBuildJobs(canvasId: string | undefined, connected: boolean) {
  const [jobs, setJobs] = useState<BuildJob[]>([])
  const waiting = jobs.some(pending)

  useEffect(() => {
    if (!canvasId || !connected) return
    let gone = false
    const read = () =>
      void api.githubBuilds(canvasId).then(
        (answer) => !gone && setJobs(answer.jobs),
        () => {
          /* the next read says */
        },
      )
    read()
    const timer = waiting ? setInterval(read, JOB_POLL_MS) : undefined
    return () => {
      gone = true
      clearInterval(timer)
    }
  }, [canvasId, connected, waiting])

  const add = (job: BuildJob) => setJobs((all) => [...all.filter((other) => other.sha !== job.sha), job])
  return { jobs, add }
}

/** The newest job for the pick: its branch's, or the one already waiting for the same commit. */
const jobFor = (jobs: BuildJob[], target: BuildTarget): BuildJob | undefined =>
  jobs
    .filter((job) => job.branch === target.branch || (job.sha === target.sha && job.state !== 'ready'))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]

function buildTargets(choices: BuildChoices): BuildTarget[] {
  const branches = choices.branches.map((b) => ({ value: b.name, label: b.name, branch: b.name, sha: b.sha }))
  const bound = branches.some((b) => b.value === choices.branch)
  const pulls = choices.pulls.map((p) => ({
    value: `pr:${p.number}`,
    label: `#${p.number} ${p.title}`,
    branch: p.branch,
    sha: p.sha,
  }))
  const missing = { value: choices.branch, label: choices.branch, branch: choices.branch }
  return [...(bound ? [] : [missing]), ...branches, ...pulls]
}

/**
 * The canvas's repository, the branch or pull request picked in it, that branch's build state, and asking for one. `repo` is null
 * for a canvas with no repository, and for a visitor who may not see it.
 */
export function useRepoBuild(canvasId: string | undefined): { repo: RepoBuild | null; error?: string } {
  const [choices, setChoices] = useState<BuildChoices | null>(null)
  const [error, setError] = useState<string>()
  const [picked, setPicked] = useState<string>()
  const [read, setRead] = useState<{ branch: string; status: NonNullable<RepoBuild['status']> | null }>()

  useEffect(() => {
    if (!canvasId) return
    api.githubBuildChoices(canvasId).then(
      (answer) => setChoices(answer.choices),
      (e: unknown) => {
        if (e instanceof ApiError && e.status === 403) return
        setError(said(e))
      },
    )
  }, [canvasId])

  const targets = choices ? buildTargets(choices) : []
  const target = targets.find((t) => t.value === (picked ?? choices?.branch))
  const repoName = choices?.repo
  const branch = target?.branch
  const { jobs, add } = useBuildJobs(canvasId, !!choices?.builderConnected)
  const job = target && jobFor(jobs, target)
  const settled = job && !pending(job) ? job.updatedAt : undefined
  const [asking, setAsking] = useState(false)
  const [refusal, setRefusal] = useState<{ value: string; message: string }>()

  useEffect(() => {
    if (!repoName || !branch) return
    const aborter = new AbortController()
    loadBuildStatus(repoName, branch, aborter.signal).then(
      (status) => setRead({ branch, status }),
      () => !aborter.signal.aborted && setRead({ branch, status: 'unreadable' }),
    )
    return () => aborter.abort()
  }, [repoName, branch, settled])

  if (!choices || !target) return { repo: null, error }
  const status = read?.branch === target.branch ? read.status : undefined
  /* a finished job older than the published status has been overtaken by a later build */
  const overtaken =
    !!job &&
    !pending(job) &&
    typeof status === 'object' &&
    !!status &&
    Date.parse(status.updatedAt ?? '') > Date.parse(job.updatedAt)

  function build() {
    if (!canvasId || !target) return
    const { value } = target
    const pick = value.startsWith('pr:') ? { pull: Number(value.slice(3)) } : { branch: value }
    setAsking(true)
    setRefusal(undefined)
    void api
      .startGithubBuild(canvasId, pick)
      .then(
        (answer) => add(answer.job),
        (e: unknown) => setRefusal({ value, message: said(e) }),
      )
      .finally(() => setAsking(false))
  }

  const refused = refusal?.value === target.value ? refusal.message : undefined
  return {
    repo: {
      choices,
      targets,
      target,
      pick: setPicked,
      status,
      job: overtaken ? undefined : job,
      settled,
      build,
      asking,
      refused,
    },
    error,
  }
}
