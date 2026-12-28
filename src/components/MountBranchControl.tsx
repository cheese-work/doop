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
import { cn } from '../lib/utils'
import { BarDivider, BarPill } from './TopBar'
import { Button } from './ui/button'

function updateBranchEdges(strip: HTMLDivElement) {
  strip.toggleAttribute('data-more-start', strip.scrollLeft > 1)
  strip.toggleAttribute('data-more-end', strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1)
}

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
  const [choices, setChoices] = useState<true | string | null>(null)
  const open = choices !== null
  const optionsId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const confirmation = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (typeof choices === 'string') confirmation.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [choices])
  useEffect(() => {
    const options = strip.current
    if (!open || !options) return
    const resize = new ResizeObserver(() => updateBranchEdges(options))
    resize.observe(options)
    if (options.firstElementChild) resize.observe(options.firstElementChild)
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (options.contains(document.activeElement)) trigger.current?.focus()
      setChoices(null)
    }
    const outside = (event: PointerEvent) => {
      if (!options.contains(event.target as Node)) setChoices((current) => (current ? true : null))
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('pointerdown', outside, true)
    return () => {
      resize.disconnect()
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pointerdown', outside, true)
    }
  }, [open])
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
  const label = <strong className="font-semibold">{app}</strong>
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

  const showResult = canEdit && !open && report && (report.undo || report.added.length > 0)
  return (
    <BarPill data-mount-branch-pill={open ? 'open' : ''} className="max-w-full gap-1 text-ink max-sm:gap-0.5">
      {canEdit ? (
        <Button
          ref={trigger}
          data-testid="mount-branch-trigger"
          variant="bare"
          size="inline"
          aria-expanded={open}
          aria-controls={open ? optionsId : undefined}
          title={title}
          disabled={busy}
          className="h-7 min-w-0 max-w-[56%] px-1 text-caption text-ink only:max-w-full sm:px-2 sm:text-label"
          onClick={() => {
            setChoices(open ? null : true)
            if (!open) load()
          }}
        >
          <span className="max-w-40 truncate">
            {label}
            {!open && ` / ${branch}`}
          </span>
        </Button>
      ) : (
        <span data-testid="mount-branch-label" className="truncate px-2" title={title}>
          {label} / {branch}
        </span>
      )}
      {(open || showResult) && <BarDivider className="mx-0 shrink-0" />}
      {canEdit && open && (
        <div
          ref={strip}
          id={optionsId}
          data-testid="mount-branch-choices"
          role="group"
          aria-label={`Branches of ${app}`}
          onScroll={(event) => updateBranchEdges(event.currentTarget)}
          className="min-w-0 scroll-px-4 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [mask-image:linear-gradient(to_right,transparent,black_var(--branch-fade-start,0px),black_calc(100%_-_var(--branch-fade-end,0px)),transparent)] data-[more-start]:[--branch-fade-start:16px] data-[more-end]:[--branch-fade-end:16px]"
        >
          <div className="flex w-max items-center gap-0.5 px-0.5 py-1 whitespace-nowrap">
            {index?.status === 'error' && <span className="px-2 text-accent-ink">{index.message}</span>}
            {published.map((target) => {
              const armed = choices === target.branch
              const shown = target.branch === branch
              return (
                <Button
                  key={target.branch}
                  ref={armed ? confirmation : undefined}
                  data-testid={`mount-branch-option-${target.branch}`}
                  title={armed ? `Confirm switch to ${target.branch}` : target.sha?.slice(0, 7)}
                  variant="bare"
                  size="inline"
                  aria-current={shown || undefined}
                  className={cn(
                    'h-7 px-2.5 text-label hover:bg-paper-deep',
                    armed && 'bg-paper-deep text-ink',
                    shown && !armed && 'bg-ink text-surface hover:bg-ink hover:text-surface disabled:opacity-100',
                  )}
                  disabled={busy || (shown && branches.length === 1)}
                  onClick={() => pick(target)}
                >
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
        </div>
      )}
      {showResult && (
        <div
          data-testid="mount-branch-result"
          data-mount-branch-result
          className="flex min-w-0 items-center gap-1.5 overflow-x-auto pr-1 whitespace-nowrap [scrollbar-width:none] max-sm:gap-1 max-sm:pr-0.5"
        >
          {report.undo && (
            <Button
              variant="bare"
              size="inline"
              title="Lost on reload"
              className="text-ink underline underline-offset-2"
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
    </BarPill>
  )
}
