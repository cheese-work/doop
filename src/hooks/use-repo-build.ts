import { useEffect, useState } from 'react'
import type { BuildChoices, BuildStatus } from '../../shared/mountApps'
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
}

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
 * The canvas's repository, the branch or pull request picked in it, and that branch's build state. `repo` is null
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
        const said = e instanceof ApiError ? e.body.error : undefined
        setError(typeof said === 'string' ? said : String(e))
      },
    )
  }, [canvasId])

  const targets = choices ? buildTargets(choices) : []
  const target = targets.find((t) => t.value === (picked ?? choices?.branch))
  const repoName = choices?.repo
  const branch = target?.branch

  useEffect(() => {
    if (!repoName || !branch) return
    const aborter = new AbortController()
    loadBuildStatus(repoName, branch, aborter.signal).then(
      (status) => setRead({ branch, status }),
      () => !aborter.signal.aborted && setRead({ branch, status: 'unreadable' }),
    )
    return () => aborter.abort()
  }, [repoName, branch])

  if (!choices || !target) return { repo: null, error }
  const status = read?.branch === target.branch ? read.status : undefined
  return { repo: { choices, targets, target, pick: setPicked, status }, error }
}
