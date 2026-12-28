import { useCallback, useEffect, useState } from 'react'
import { publishedBuildOf, type MountedApp } from '../../shared/mountApps'
import { mountBranches, otherMountBranch } from '../../shared/mountSwitch'
import { useRepoBuild } from '../hooks/use-repo-build'
import {
  MOUNT_SCREEN_PRESETS,
  insertMountedScreens,
  loadMountedApps,
  type MountedAppsState,
} from '../lib/mountedScreens'
import { mountMoveLabel, switchMountBranch } from '../lib/mountSwitch'
import { currentPageCanvas } from '../lib/pages'
import { useStore } from '../lib/store'
import { RepoBuildSection } from './RepoBuildSection'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Modal, ModalLede, ModalTitle } from './ui/modal'
import { Pressable } from './ui/pressable'
import { Segmented, SegmentedItem } from './ui/segmented'
import { toggleChipVariants } from './ui/toggle-chip'

function formatUpdated(updatedAt: string): string {
  const d = new Date(updatedAt)
  return Number.isNaN(d.getTime()) ? updatedAt : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

function Notice({ testId, title, children }: { testId: string; title: string; children?: React.ReactNode }) {
  return (
    <div data-testid={testId} role="status" className="mt-4 rounded-row bg-paper-deep px-4 py-5 text-center">
      <p className="text-copy font-medium text-ink">{title}</p>
      {children && <div className="mt-1.5 text-body text-ink-soft">{children}</div>}
    </div>
  )
}

/**
 * Insert Mounted Screen: pick a published `<app> / <branch>` (the host's `/api/mounts/apps/index.json`),
 * choose some or all of its screens (or name one) and a viewport, and they land on the active page as frames.
 */
export function MountedScreenPicker({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<MountedAppsState | null>(null)
  const [screen, setScreen] = useState('')
  const [presetId, setPresetId] = useState<string>(MOUNT_SCREEN_PRESETS[0]!.id)
  const [busy, setBusy] = useState<string | null>(null)
  const [insertError, setInsertError] = useState<string | null>(null)
  /** the chosen screen names, per build (`mountUrl`) */
  const [chosen, setChosen] = useState<Record<string, string[]>>({})
  /** an insert that waits: the page already shows another branch of that app */
  const [offer, setOffer] = useState<{ app: MountedApp; shown: string } | null>(null)
  /** a switch that waits for a yes: it would merge the branches on the page */
  const [confirming, setConfirming] = useState(false)
  const canvasId = useStore((s) => s.canvas?.id)
  const { repo, error: repoError } = useRepoBuild(canvasId)
  const published =
    repo && state?.status === 'ok'
      ? publishedBuildOf(
          state.apps,
          repo.choices.repo,
          repo.target.branch,
          typeof repo.status === 'object' ? (repo.status ?? undefined) : undefined,
        )
      : undefined
  const apps =
    state?.status !== 'ok' ? [] : published ? [published, ...state.apps.filter((a) => a !== published)] : state.apps

  const choose = (app: MountedApp, names: string[]) => setChosen((all) => ({ ...all, [app.mountUrl]: names }))

  const load = useCallback((signal?: AbortSignal) => {
    loadMountedApps(fetch, signal).then(setState, () => {
      /* aborted: the picker is gone */
    })
  }, [])
  useEffect(() => {
    const ctl = new AbortController()
    load(ctl.signal)
    return () => ctl.abort()
  }, [load, repo?.settled])

  function retry() {
    setState(null)
    load()
  }

  async function switchTo(app: MountedApp) {
    setBusy(app.mountUrl)
    await switchMountBranch(app)
    /* the page's branch control says how it went */
    onClose()
  }

  async function insert(app: MountedApp, alongside = false) {
    const canvasId = useStore.getState().canvas?.id
    if (!canvasId || busy) return
    const shown = !alongside && otherMountBranch(currentPageCanvas()?.frames ?? [], app.app, app.branch)
    setConfirming(false)
    if (shown) return setOffer({ app, shown })
    setOffer(null)
    const preset = MOUNT_SCREEN_PRESETS.find((p) => p.id === presetId)
    const picked = app.screens.filter((name) => chosen[app.mountUrl]?.includes(name))
    const wanted = picked.length ? picked : screen.trim() ? [screen] : []
    const total = wanted.length || 1
    setBusy(app.mountUrl)
    setInsertError(null)
    const created = await insertMountedScreens(canvasId, app, wanted, preset)
    if (created.length === total) return onClose()
    /* the ones that landed come off the choice, so trying again does not add them twice */
    choose(app, picked.slice(created.length))
    const did = created.length ? `Inserted ${created.length} of ${total} from` : 'Couldn’t insert'
    setInsertError(`${did} ${app.app} / ${app.branch}. Check that you can edit this canvas, then try again.`)
    setBusy(null)
  }

  return (
    <Modal
      size="md"
      onClose={onClose}
      data-testid="mounted-screen-picker"
      onEscapeKeyDown={(event) => {
        if (!confirming) return
        event.preventDefault()
        setConfirming(false)
      }}
      onClickCapture={(event) => {
        if (confirming && !(event.target as Element).closest('[data-testid="mounted-switch-offer"]')) {
          setConfirming(false)
        }
      }}
    >
      <ModalTitle>Insert Mounted Screen</ModalTitle>
      <ModalLede>Pick a published app branch to put its live screen on this page.</ModalLede>

      <div className="mt-4 grid gap-3">
        <label className="grid gap-1 text-label text-ink-soft">
          Screen (optional)
          <Input
            data-testid="mounted-screen-input"
            variant="well"
            inputSize="md"
            value={screen}
            maxLength={200}
            placeholder="Defaults to the branch’s first screen, or choose screens below"
            onChange={(e) => setScreen(e.target.value)}
          />
        </label>
        <div className="grid gap-1 text-label text-ink-soft">
          Viewport
          <Segmented value={presetId} onValueChange={setPresetId} aria-label="Viewport" className="flex-wrap">
            {MOUNT_SCREEN_PRESETS.map((p) => (
              <SegmentedItem key={p.id} value={p.id} data-testid={`mounted-preset-${p.id}`}>
                {p.label}
              </SegmentedItem>
            ))}
          </Segmented>
        </div>
      </div>

      <div className="mt-4">
        {repo && <RepoBuildSection repo={repo} published={published} />}
        {repoError && (
          <p data-testid="repo-build-error" role="alert" className="text-body text-accent-ink">
            {repoError}
          </p>
        )}
      </div>

      {state === null && (
        <p data-testid="mounted-apps-loading" role="status" className="mt-4 text-body text-ink-soft">
          Loading published screens…
        </p>
      )}
      {state?.status === 'unconfigured' && (
        <Notice testId="mounted-apps-unconfigured" title="Mounted screens are not set up on this server">
          Ask whoever runs this Doop to set <code>MOUNT_UPSTREAM_URL</code> to the mount host.
        </Notice>
      )}
      {state?.status === 'empty' && (
        <Notice testId="mounted-apps-empty" title="Nothing is published yet">
          Push a design branch and wait for it to build; it will show up here.
        </Notice>
      )}
      {state?.status === 'error' && (
        <div
          data-testid="mounted-apps-error"
          role="alert"
          className="mt-4 rounded-row bg-paper-deep px-4 py-5 text-center"
        >
          <p className="text-body text-ink">{state.message}</p>
          <Button data-testid="mounted-apps-retry" className="mt-3" onClick={retry}>
            Retry
          </Button>
        </div>
      )}
      {state?.status === 'ok' && (
        <ul className="mt-4 grid max-h-96 gap-1 overflow-y-auto" aria-label="Published app branches">
          {apps.map((app) => {
            const picked = app.screens.filter((name) => chosen[app.mountUrl]?.includes(name))
            const all = picked.length === app.screens.length
            const many = picked.length > 1 ? `${picked.length} screens` : '1 screen'
            return (
              <li
                key={app.mountUrl}
                data-testid="mounted-app-row"
                className="flex items-start gap-3 rounded-row px-3 py-2 hover:bg-paper-deep"
              >
                <div className="min-w-0 flex-1">
                  <div data-testid="mounted-app-name" className="truncate text-copy font-medium text-ink">
                    {app.app} / {app.branch}
                  </div>
                  <div className="text-label text-ink-soft">
                    {app.updatedAt && <time dateTime={app.updatedAt}>Updated {formatUpdated(app.updatedAt)}</time>}
                    {app.sha && <span title={app.sha}> · {app.sha.slice(0, 7)}</span>}
                  </div>
                  {app.screens.length > 0 && (
                    <>
                      <Button
                        data-testid="mounted-choose-all"
                        size="inline"
                        disabled={busy !== null}
                        onClick={() => choose(app, all ? [] : app.screens)}
                      >
                        {all ? 'Clear' : `Choose all (${app.screens.length})`}
                      </Button>
                      <ul aria-label={`Screens in ${app.app} / ${app.branch}`} className="mt-1 flex flex-wrap gap-1">
                        {app.screens.map((name) => {
                          const on = picked.includes(name)
                          return (
                            <li key={name}>
                              <Pressable
                                data-testid="mounted-screen-chip"
                                aria-pressed={on}
                                focus="ring"
                                layout="inline"
                                disabled={busy !== null}
                                className={toggleChipVariants({ state: on ? 'on' : 'off', size: 'sm' })}
                                onClick={() =>
                                  choose(app, on ? picked.filter((other) => other !== name) : [...picked, name])
                                }
                              >
                                {name}
                              </Pressable>
                            </li>
                          )
                        })}
                      </ul>
                    </>
                  )}
                  {offer?.app.mountUrl === app.mountUrl && (
                    <div data-testid="mounted-switch-offer" role="alert" className="mt-2 text-body text-ink">
                      <span>
                        {confirming
                          ? mountMoveLabel(currentPageCanvas()?.frames ?? [], app)
                          : `This page already shows ${app.app} / ${offer.shown}. Switch those screens to ${app.branch}?`}
                      </span>
                      <div className="mt-1.5 flex gap-3">
                        <Button
                          data-testid="mounted-switch"
                          variant="primary"
                          size="sm"
                          disabled={busy !== null}
                          onClick={() => {
                            const branches = mountBranches(currentPageCanvas()?.frames ?? [], app.app)
                            if (confirming || branches.size < 2) void switchTo(app)
                            else setConfirming(true)
                          }}
                        >
                          {confirming ? 'Switch' : `Switch to ${app.branch}`}
                        </Button>
                        <Button
                          size="inline"
                          disabled={busy !== null}
                          onClick={() => (confirming ? setConfirming(false) : void insert(app, true))}
                        >
                          {confirming ? 'Cancel' : 'Insert alongside'}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
                <Button
                  data-testid="mounted-app-insert"
                  variant="primary"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => void insert(app)}
                >
                  {busy === app.mountUrl ? 'Inserting…' : picked.length ? `Insert ${many}` : 'Insert'}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {insertError && (
        <p data-testid="mounted-insert-error" role="alert" className="mt-3 text-body text-accent-ink">
          {insertError}
        </p>
      )}
    </Modal>
  )
}
