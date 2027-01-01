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
import {
  mountBranchLabel,
  mountMoveLabel,
  mountSwitchPage,
  switchMountBranch,
  useMountSwitch,
} from '../lib/mountSwitch'
import { usePageCanvas } from '../lib/pages'
import { useStore } from '../lib/store'
import { cn } from '../lib/utils'
import { BarDivider, BarPill } from './TopBar'
import { Button } from './ui/button'
import { Input } from './ui/input'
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
    <div data-mount-branch-control className="flex min-w-0 flex-wrap items-center gap-1.5">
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
  const pill = useRef<HTMLDivElement>(null)
  const [details, setDetails] = useState(false)
  const [query, setQuery] = useState('')
  function close() {
    setChoices(null)
    setDetails(false)
    setQuery('')
  }
  useEffect(() => {
    if (!open && !details) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (pill.current?.contains(document.activeElement)) trigger.current?.focus()
      close()
    }
    const outside = (event: PointerEvent) => {
      if (!pill.current?.contains(event.target as Node)) setChoices((current) => (current ? true : null))
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('pointerdown', outside, true)
    }
  }, [open, details])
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

  const published = index?.status === 'ok' ? index.apps.filter((entry) => entry.app === app) : []
  const mixed = branches.length > 1
  const branch = mixed ? undefined : branches[0]
  const known = repo?.choices
  const pullTitles = new Map<string, string>()
  for (const pull of known?.pulls ?? []) {
    const build = known && publishedBuildOf(published, known.repo, pull.branch)
    if (build && !pullTitles.has(build.branch)) pullTitles.set(build.branch, pull.title)
  }
  const baseLabelOf = (name: string) => mountBranchLabel(name, pullTitles.get(name))
  const branchesByLabel = new Map<string, string[]>()
  for (const { branch: name } of published) {
    const label = baseLabelOf(name)
    const group = branchesByLabel.get(label)
    if (group) group.push(name)
    else branchesByLabel.set(label, [name])
  }
  const distinctLabels = new Map<string, string>()
  const usedLabels = new Set(branchesByLabel.keys())
  for (const [label, group] of branchesByLabel) {
    if (group.length < 2) continue
    let number = 0
    for (const name of group.sort()) {
      let distinctLabel: string
      do {
        number += 1
        distinctLabel = `${label} (${number})`
      } while (usedLabels.has(distinctLabel))
      usedLabels.add(distinctLabel)
      distinctLabels.set(name, distinctLabel)
    }
  }
  const labelOf = (name: string) => distinctLabels.get(name) ?? baseLabelOf(name)
  const label = <strong className="font-semibold">{app}</strong>
  const term = query.trim().toLowerCase()
  const matches = (value: string) => value.toLowerCase().includes(term)
  const options = published
    .filter((entry) => !term || matches(entry.branch) || matches(labelOf(entry.branch)))
    .sort(
      (a, b) =>
        Number(branches.includes(b.branch)) - Number(branches.includes(a.branch)) ||
        (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''),
    )
    .slice(0, 3)

  const waiting =
    details && (index?.status === 'ok' || index?.status === 'empty')
      ? [
          ...new Set([
            ...branches.filter((name) => !published.some((entry) => entry.branch === name)),
            ...(term && known && published.some((entry) => publishedBuildOf([entry], known.repo, entry.branch))
              ? known.branches
                  .map((entry) => entry.name)
                  .filter((name) => !publishedBuildOf(published, known.repo, name))
              : []),
          ]),
        ]
          .filter((name) => !term || matches(name) || matches(labelOf(name)))
          .slice(0, 3)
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
    close()
    void switchMountBranch(target)
  }

  const showResult = canEdit && !open && report && (report.undo || report.added.length > 0)
  const mountedTab = 'bg-ink text-surface hover:bg-ink hover:text-surface disabled:opacity-100'
  return (
    <BarPill
      elementRef={pill}
      data-mount-branch-pill={open || details ? 'open' : ''}
      className={cn('max-w-full gap-1 text-ink max-sm:gap-0.5', (open || details) && 'h-auto min-h-9 flex-wrap py-0.5')}
    >
      {canEdit ? (
        <Button
          ref={trigger}
          data-testid="mount-branch-trigger"
          variant="bare"
          size="inline"
          aria-expanded={open}
          aria-controls={open ? optionsId : undefined}
          disabled={busy}
          className="h-auto min-h-7 min-w-0 shrink px-1 text-caption wrap-anywhere whitespace-normal text-ink sm:px-2 sm:text-label"
          onClick={() => {
            if (open) close()
            else {
              setChoices(true)
              load()
            }
          }}
        >
          <span>
            {label}
            {!open && ` / ${branch ? labelOf(branch) : 'mixed'}`}
          </span>
        </Button>
      ) : (
        <span data-testid="mount-branch-label" className="px-2 wrap-anywhere">
          {label} / {branch ? labelOf(branch) : 'mixed'}
        </span>
      )}
      {open && (
        <div
          id={optionsId}
          data-testid="mount-branch-choices"
          role="group"
          aria-label={`Branches of ${app}`}
          className="flex min-w-0 max-w-full flex-wrap items-center gap-0.5"
        >
          {index?.status === 'error' && <span className="px-2 text-accent-ink">{index.message}</span>}
          {options.map((target, position) => {
            const armed = choices === target.branch
            const shown = branches.includes(target.branch)
            const name = labelOf(target.branch)
            return (
              <Button
                key={target.branch}
                data-testid={`mount-branch-option-${target.branch}`}
                variant="bare"
                size="inline"
                aria-current={shown && !mixed ? true : undefined}
                aria-label={shown && mixed && !armed ? `${name} (mounted)` : undefined}
                className={cn(
                  'h-auto min-h-7 min-w-0 max-w-[min(100%,13rem)] shrink px-2 text-label wrap-anywhere whitespace-normal hover:bg-paper-deep max-sm:px-1.5 max-sm:text-caption',
                  !details && position >= 2 && !shown && 'max-sm:hidden',
                  armed && 'bg-paper-deep text-ink',
                  shown && !armed && mountedTab,
                )}
                disabled={busy || (shown && !mixed)}
                onClick={() => pick(target)}
              >
                {armed ? mountMoveLabel(frames, target) : name}
              </Button>
            )
          })}
        </div>
      )}
      {(open || !canEdit) && (
        <Button
          variant="bare"
          size="inline"
          className="min-h-7 px-1"
          aria-expanded={details}
          onClick={() => {
            setDetails(!details)
            setQuery('')
          }}
        >
          Details
        </Button>
      )}
      {details && (
        <div data-mount-branch-details className="w-full min-w-0 space-y-1 px-2 pb-1 text-caption wrap-anywhere">
          {canEdit && (
            <Input
              variant="bare"
              inputSize="auto"
              aria-label="Find a branch"
              placeholder="Find a branch"
              className="w-full rounded-control border border-line-soft px-2 py-1"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setChoices(true)
              }}
            />
          )}
          {options
            .filter((entry) => canEdit || branches.includes(entry.branch))
            .map((entry) => (
              <div key={entry.branch}>
                {distinctLabels.has(entry.branch) && <>{labelOf(entry.branch)} · </>}
                {entry.branch}
                {entry.sha && <> · {entry.sha}</>}
              </div>
            ))}
          {waiting.map((name) => (
            <div key={name}>{name} · This branch isn’t ready.</div>
          ))}
          {term && !options.length && !waiting.length && <div>No matching branch.</div>}
        </div>
      )}
      {showResult && <BarDivider className="mx-0 shrink-0" />}
      {showResult && (
        <div
          data-testid="mount-branch-result"
          data-mount-branch-result={report.added.length ? 'with-new' : ''}
          className="flex min-w-0 max-w-[55%] shrink-0 items-center gap-1.5 overflow-x-auto pr-1 whitespace-nowrap [scrollbar-width:none] max-sm:gap-1 max-sm:pr-0.5"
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
