import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { publishedBuildOf, type MountedApp } from '../../shared/mountApps'
import { mountRef } from '../../shared/mountSwitch'
import type { Frame } from '../../shared/types'
import { useRepoBuild } from '../hooks/use-repo-build'
import { undo } from '../lib/history'
import {
  MOUNT_SCREEN_PRESETS,
  insertMountedScreens,
  loadMountedApps,
  type MountedAppsState,
} from '../lib/mountedScreens'
import { mountMoveLabel, mountSwitchPage, switchMountBranch, useMountSwitch } from '../lib/mountSwitch'
import { usePageCanvas } from '../lib/pages'
import { useStore } from '../lib/store'
import { Button } from './ui/button'
import { CheckIcon, ChevronDownIcon } from './ui/icons'

/** The app, branch and commit of the open page's mounted screens, and the way to another published branch (RC-619). */
export function MountBranchControl({ canEdit }: { canEdit: boolean }) {
  const canvas = usePageCanvas()
  const pageId = useStore(mountSwitchPage)
  const apps = new Map<string, Set<string>>()
  for (const frame of canvas?.frames ?? []) {
    const ref = mountRef(frame.html)
    if (!ref) continue
    if (!apps.has(ref.app)) apps.set(ref.app, new Set())
    apps.get(ref.app)!.add(ref.branch)
  }
  if (!canvas || !apps.size) return null
  return (
    <div data-mount-branch-control className="flex min-w-0 items-center gap-1.5">
      {[...apps].map(([app, branches]) => (
        <AppBranch
          key={JSON.stringify([canvas.id, pageId, app])}
          app={app}
          branches={[...branches]}
          frames={canvas.frames}
          canEdit={canEdit}
          canvasId={canvas.id}
          pageId={pageId}
        />
      ))}
    </div>
  )
}

function AppBranch(props: {
  canvasId: string
  pageId: string | null
  app: string
  branches: string[]
  frames: Frame[]
  canEdit: boolean
}) {
  const { canvasId, pageId, app, branches, frames, canEdit } = props
  const [choices, setChoices] = useState<true | MountedApp | null>(null)
  const open = choices !== null
  const optionsId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const confirm = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.getElementById(optionsId)?.contains(document.activeElement)) trigger.current?.focus()
      setChoices(null)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [open, optionsId])
  useEffect(() => {
    if (choices && choices !== true) confirm.current?.focus()
  }, [choices])
  const [index, setIndex] = useState<MountedAppsState | null>(null)
  const busy = useMountSwitch((s) => s.busy)
  const last = useMountSwitch((s) => s.report)
  const { repo } = useRepoBuild(canEdit ? canvasId : undefined)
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
    last.pageId === pageId &&
    (last.error || branches.includes(last.target.branch))
      ? last
      : null

  async function add(target: MountedApp, screens: string[]) {
    const width = frames.find((f) => mountRef(f.html)?.app === app)?.width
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
    const added = screens.slice(created.length)
    const did = created.length ? `Added ${created.length} of ${screens.length}` : 'Couldn’t add the'
    const addError = added.length
      ? `${did} new screens. Check that you can edit this canvas, then try again.`
      : undefined
    useMountSwitch.setState({ report: { ...before, added, addError } })
  }

  function pick(target: MountedApp) {
    setChoices(null)
    void switchMountBranch(target)
  }

  const choice = 'h-7 shrink-0 gap-1.5 rounded-tag px-2 text-caption'
  return (
    <div className="relative min-w-0 max-w-full">
      <div className="flex min-w-0 items-center rounded-pill bg-surface text-label font-medium text-ink shadow-float">
        {canEdit ? (
          <Button
            ref={trigger}
            data-testid="mount-branch-trigger"
            variant="bare"
            aria-expanded={open}
            aria-controls={open ? optionsId : undefined}
            title={label}
            disabled={busy}
            className="h-8 min-w-0 max-w-[45%] shrink-0 px-2.5 text-ink only:max-w-full"
            onClick={() => {
              setChoices(open ? null : true)
              if (!open) load()
            }}
          >
            <span className={open ? 'max-w-36 truncate max-sm:sr-only' : 'max-w-36 truncate'}>{label}</span>
            <ChevronDownIcon className={open ? 'size-3 rotate-180' : 'size-3'} aria-hidden />
          </Button>
        ) : (
          <span data-testid="mount-branch-label" className="truncate px-3 py-2" title={label}>
            {label}
          </span>
        )}
        {canEdit && open && (
          <div
            id={optionsId}
            data-testid="mount-branch-choices"
            role="group"
            aria-label={`Branches of ${app}`}
            className="flex min-w-0 basis-auto items-center gap-1 overflow-x-auto overscroll-x-contain py-0.5 pr-0.5 whitespace-nowrap [scrollbar-width:none] [&>*]:shrink-0"
          >
            {index?.status === 'error' && <span className="px-2 text-accent-ink">{index.message}</span>}
            {choices !== true ? (
              <div className="flex items-center gap-2 rounded-tag bg-paper-deep px-2 py-1 text-caption">
                <span>{mountMoveLabel(frames, choices)}</span>
                <Button ref={confirm} variant="primary" size="pill" disabled={busy} onClick={() => pick(choices)}>
                  Switch
                </Button>
                <Button
                  size="inline"
                  onClick={() => {
                    setChoices(true)
                    trigger.current?.focus()
                  }}
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <>
                {published.map((target) => {
                  const shown = branches.includes(target.branch)
                  return (
                    <Button
                      key={target.branch}
                      data-testid={`mount-branch-option-${target.branch}`}
                      variant="bare"
                      aria-current={shown || undefined}
                      className={choice}
                      disabled={busy || (shown && branches.length === 1)}
                      onClick={() => {
                        if (branches.length > 1) setChoices(target)
                        else pick(target)
                      }}
                    >
                      {shown && <CheckIcon className="size-3" aria-hidden />}
                      {target.branch} <span className="font-mono text-ink-faint">{target.sha?.slice(0, 7)}</span>
                    </Button>
                  )
                })}
                {unbuilt.map((name) => (
                  <span key={name} className="px-2 text-caption text-ink-faint">
                    {name} · not built
                  </span>
                ))}
              </>
            )}
          </div>
        )}
      </div>
      {report && canEdit && (
        <div
          data-testid="mount-branch-result"
          role="status"
          className="absolute top-full left-0 mt-1.5 grid w-max max-w-[min(360px,50vw)] gap-1 rounded-card bg-surface px-3 py-2 text-label text-ink shadow-float"
        >
          {report.undo && (
            <div className="flex flex-wrap items-baseline gap-x-2">
              {!report.error && <span>Switched to {report.target.branch}.</span>}
              <Button
                size="inline"
                onClick={async () => {
                  if ((await undo(report.undo)) && useMountSwitch.getState().report === report) {
                    useMountSwitch.setState({ report: null })
                  }
                }}
              >
                Undo
              </Button>
              <span className="text-caption text-ink-soft">Available until you reload.</span>
            </div>
          )}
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
    </div>
  )
}
