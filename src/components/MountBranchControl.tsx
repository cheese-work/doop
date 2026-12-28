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

/** A compact branch switcher for each mounted app on the open page. */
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
          showApp={apps.size > 1}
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
  showApp: boolean
  branches: string[]
  frames: Frame[]
  canEdit: boolean
}) {
  const { canvasId, pageId, app, showApp, branches, frames, canEdit } = props
  const [choices, setChoices] = useState<true | string | null>(null)
  const open = choices !== null
  const optionsId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const options = document.getElementById(optionsId)
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (options?.contains(document.activeElement)) trigger.current?.focus()
      setChoices(null)
    }
    const outside = (event: PointerEvent) => {
      if (!options?.contains(event.target as Node)) setChoices((current) => (current ? true : null))
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pointerdown', outside, true)
    }
  }, [open, optionsId])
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
  const current = published.find((entry) => entry.branch === branch)
  const readable = index?.status === 'ok' || index?.status === 'empty'
  const label = showApp ? `${app} / ${branch}` : branch
  const build = current?.sha?.slice(0, 7) ?? (!current && readable ? 'not built' : undefined)
  const title = [app, branches.join(', '), build].filter(Boolean).join(' · ')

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
    branches.includes(last.target.branch)
      ? last
      : null

  async function add() {
    if (!report) return
    const width = frames.find((frame) => mountRef(frame.html)?.app === app)?.width
    const preset = MOUNT_SCREEN_PRESETS.find((preset) => preset.width === width)
    setAdding(true)
    const created = await insertMountedScreens(canvasId, report.target, report.added, preset)
    setAdding(false)
    if (useMountSwitch.getState().report !== report) return
    const added = report.added.slice(created.length)
    useMountSwitch.setState({ report: { ...report, added } })
    if (added.length) {
      const did = created.length ? `Added ${created.length} of ${report.added.length}` : 'Couldn’t add the'
      useStore.getState().pushNotice(`${did} new screens. Check that you can edit this canvas, then try again.`)
    }
  }

  function pick(target: MountedApp) {
    if (branches.length > 1 && choices !== target.branch) {
      setChoices(target.branch)
      return
    }
    setChoices(null)
    void switchMountBranch(target)
  }

  const choice = 'h-7 shrink-0 gap-1.5 rounded-tag px-2 text-caption'
  return (
    <div className="flex min-w-0 max-w-full items-center rounded-pill bg-surface text-label font-medium text-ink shadow-float">
      {canEdit ? (
        <Button
          ref={trigger}
          data-testid="mount-branch-trigger"
          variant="bare"
          aria-expanded={open}
          aria-controls={open ? optionsId : undefined}
          title={title}
          disabled={busy}
          className="h-8 min-w-0 max-w-[45%] shrink-0 px-2.5 text-ink only:max-w-full max-sm:px-1.5"
          onClick={() => {
            setChoices(open ? null : true)
            if (!open) load()
          }}
        >
          <span className={open ? 'sr-only' : 'max-w-36 truncate'}>{label}</span>
          <ChevronDownIcon className={open ? 'size-3 rotate-180' : 'size-3'} aria-hidden />
        </Button>
      ) : (
        <span data-testid="mount-branch-label" className="truncate px-3 py-2" title={title}>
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
          {published.map((target) => {
            const armed = choices === target.branch
            const shown = target.branch === branch
            return (
              <Button
                key={target.branch}
                data-testid={`mount-branch-option-${target.branch}`}
                title={armed ? `Confirm switch to ${target.branch}` : target.sha?.slice(0, 7)}
                variant={armed ? 'primary' : 'bare'}
                aria-current={shown || undefined}
                className={choice}
                disabled={busy || (shown && branches.length === 1)}
                onClick={() => pick(target)}
              >
                {shown && !armed && <CheckIcon className="size-3" aria-hidden />}
                {armed ? mountMoveLabel(frames, target) : target.branch}
              </Button>
            )
          })}
          {unbuilt.map((name) => (
            <span key={name} className="px-2 text-caption text-ink-faint" title="not built">
              {name}
            </span>
          ))}
        </div>
      )}
      {canEdit && !open && report && (
        <div
          data-testid="mount-branch-result"
          data-mount-branch-result
          className="flex min-w-0 items-center gap-2 overflow-x-auto pr-2 whitespace-nowrap [scrollbar-width:none]"
        >
          {report.undo && (
            <Button
              variant="bare"
              size="inline"
              title="Lost on reload"
              onClick={async () => {
                if ((await undo(report.undo)) && useMountSwitch.getState().report === report) {
                  useMountSwitch.setState({ report: null })
                }
              }}
            >
              Undo
            </Button>
          )}
          {report.added.length > 0 && (
            <Button
              data-testid="mount-branch-add"
              variant="bare"
              size="inline"
              disabled={adding}
              onClick={() => void add()}
            >
              +{report.added.length} {report.added.length === 1 ? 'screen' : 'screens'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
