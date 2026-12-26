import { useCallback, useEffect, useState } from 'react'
import { publishedBuildOf, type MountedApp } from '../../shared/mountApps'
import { pageMounts } from '../../shared/mountSwitch'
import type { Frame } from '../../shared/types'
import { useRepoBuild } from '../hooks/use-repo-build'
import {
  MOUNT_SCREEN_PRESETS,
  insertMountedScreens,
  loadMountedApps,
  type MountedAppsState,
} from '../lib/mountedScreens'
import { switchMountBranch, useMountSwitch } from '../lib/mountSwitch'
import { usePageCanvas } from '../lib/pages'
import { MountMergeConfirm, mergesBranches } from './MountMergeConfirm'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { ChevronDownIcon } from './ui/icons'

/** The app, branch and commit of the open page's mounted screens, and the way to another published branch (RC-619). */
export function MountBranchControl({ canEdit }: { canEdit: boolean }) {
  const canvas = usePageCanvas()
  const mounts = pageMounts(canvas?.frames ?? [])
  if (!canvas || !mounts.length) return null
  return (
    <div className="pointer-events-none absolute top-3.5 left-1/2 z-20 max-md:top-16 flex w-max max-w-[calc(100%-16px)] -translate-x-1/2 flex-col items-center gap-1.5 [&>*]:pointer-events-auto">
      {mounts.map(({ app, branches }) => (
        <AppBranch
          key={app}
          canvasId={canvas.id}
          app={app}
          branches={branches}
          frames={canvas.frames}
          canEdit={canEdit}
        />
      ))}
    </div>
  )
}

function AppBranch(props: { canvasId: string; app: string; branches: string[]; frames: Frame[]; canEdit: boolean }) {
  const { canvasId, app, branches, frames, canEdit } = props
  const [index, setIndex] = useState<MountedAppsState | null>(null)
  const busy = useMountSwitch((s) => s.busy)
  const last = useMountSwitch((s) => s.report)
  const { repo } = useRepoBuild(canEdit ? canvasId : undefined)
  /** a switch that waits for a yes: it would merge the branches on the page */
  const [merge, setMerge] = useState<MountedApp | null>(null)
  const [adding, setAdding] = useState(false)

  const load = useCallback((signal?: AbortSignal) => {
    loadMountedApps(fetch, signal).then(setIndex, () => {
      /* aborted: the control is gone */
    })
  }, [])
  useEffect(() => {
    const ctl = new AbortController()
    load(ctl.signal)
    return () => ctl.abort()
  }, [load])

  const published = index?.status === 'ok' ? index.apps.filter((a) => a.app === app) : []
  const [branch] = branches
  const current = branches.length === 1 ? published.find((a) => a.branch === branch) : undefined
  /* only a list that was read can say a branch has no build */
  const readable = index?.status === 'ok' || index?.status === 'empty'
  const commit = current ? current.sha?.slice(0, 7) : readable ? 'not built' : undefined
  const label = [app, ...(branches.length === 1 ? [branch, commit] : [`${branches.length} branches`])]
    .filter(Boolean)
    .join(' · ')

  /* branches of the bound repository with no build, when that repository is this app's */
  const repoName = repo?.choices.repo
  const unbuilt =
    repoName && published.some((a) => publishedBuildOf([a], repoName, a.branch))
      ? repo.choices.branches.map((b) => b.name).filter((name) => !publishedBuildOf(published, repoName, name))
      : []

  /* a switch that was since undone has nothing left to say, unless it failed */
  const report =
    last &&
    last.target.app === app &&
    last.canvasId === canvasId &&
    (last.error || branches.includes(last.target.branch))
      ? last
      : null

  async function add(target: MountedApp, screens: string[]) {
    const width = frames.find((f) => pageMounts([f])[0]?.app === app)?.width
    const preset = MOUNT_SCREEN_PRESETS.find((p) => p.width === width)
    const before = useMountSwitch.getState().report
    if (!before) return
    setAdding(true)
    useMountSwitch.setState({ report: { ...before, addError: undefined } })
    const pending = useMountSwitch.getState().report
    const created = await insertMountedScreens(canvasId, target, screens, preset)
    setAdding(false)
    /* a switch or Dismiss since then has the say */
    if (useMountSwitch.getState().report !== pending) return
    if (created.length === screens.length) return useMountSwitch.setState({ report: null })
    const did = created.length ? `Added ${created.length} of ${screens.length}` : 'Couldn’t add the'
    const addError = `${did} new screens. Check that you can edit this canvas, then try again.`
    useMountSwitch.setState({ report: { ...before, added: screens.slice(created.length), addError } })
  }

  const chip = 'rounded-pill bg-surface text-label font-medium text-ink shadow-float'

  return (
    <>
      {canEdit ? (
        <DropdownMenu onOpenChange={(open) => open && load()}>
          <DropdownMenuTrigger asChild>
            <Button data-testid="mount-branch-trigger" variant="bare" disabled={busy} className={`h-8 px-3 ${chip}`}>
              <span className="max-w-[60vw] truncate">{label}</span>
              <ChevronDownIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" width="lg">
            {index?.status === 'error' && <p className="px-2.5 py-2 text-label text-accent-ink">{index.message}</p>}
            <DropdownMenuRadioGroup
              value={branches.length === 1 ? branch : ''}
              onValueChange={(name) => {
                const target = published.find((a) => a.branch === name)
                if (target && mergesBranches(app)) setMerge(target)
                else if (target) void switchMountBranch(target)
              }}
            >
              {published.map((a) => (
                <DropdownMenuRadioItem
                  key={a.branch}
                  value={a.branch}
                  data-testid={`mount-branch-option-${a.branch}`}
                  description={a.sha?.slice(0, 7)}
                >
                  {a.branch}
                </DropdownMenuRadioItem>
              ))}
              {unbuilt.map((name) => (
                <DropdownMenuRadioItem key={name} value={name} disabled description="not built">
                  {name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span data-testid="mount-branch-label" className={`px-3 py-2 ${chip}`}>
          {label}
        </span>
      )}
      {merge && (
        <MountMergeConfirm
          target={merge}
          onCancel={() => setMerge(null)}
          onConfirm={() => void switchMountBranch(merge)}
        />
      )}
      {report && (report.error || report.missing.length > 0 || report.added.length > 0) && (
        <div
          data-testid="mount-branch-result"
          role="status"
          className="flex max-w-[360px] flex-col items-start gap-1.5 rounded-card bg-surface px-3 py-2 text-label text-ink shadow-float"
        >
          {report.error && (
            <p data-testid="mount-branch-error" className="text-accent-ink">
              {report.error}
            </p>
          )}
          {report.missing.length > 0 && (
            <p>
              Not in {report.target.branch}: {report.missing.join(', ')}
            </p>
          )}
          {report.added.length > 0 && <p className="text-ink-soft">New here: {report.added.join(', ')}</p>}
          {report.addError && (
            <p data-testid="mount-branch-add-error" className="text-accent-ink">
              {report.addError}
            </p>
          )}
          <div className="flex gap-3">
            {report.added.length > 0 && (
              <Button
                data-testid="mount-branch-add"
                size="inline"
                disabled={adding}
                onClick={() => void add(report.target, report.added)}
              >
                Add {report.added.length} new {report.added.length === 1 ? 'screen' : 'screens'}
              </Button>
            )}
            <Button size="inline" onClick={() => useMountSwitch.setState({ report: null })}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
    </>
  )
}
