import { useCallback, useEffect, useState } from 'react'
import type { MountedApp } from '../../shared/mountApps'
import {
  MOUNT_SCREEN_PRESETS,
  insertMountedScreen,
  loadMountedApps,
  type MountedAppsState,
} from '../lib/mountedScreens'
import { useStore } from '../lib/store'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Modal, ModalLede, ModalTitle } from './ui/modal'
import { Segmented, SegmentedItem } from './ui/segmented'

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
 * Insert Mounted Screen: pick a published `<app> / <branch>` (the host's `GET /api/mounts/apps/index.json`),
 * optionally name the screen and a viewport, and the mount lands on the active page as a frame.
 */
export function MountedScreenPicker({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<MountedAppsState | null>(null)
  const [screen, setScreen] = useState('')
  const [presetId, setPresetId] = useState<string>(MOUNT_SCREEN_PRESETS[0]!.id)
  const [busy, setBusy] = useState<string | null>(null)
  const [insertError, setInsertError] = useState<string | null>(null)

  const load = useCallback((signal?: AbortSignal) => {
    loadMountedApps(fetch, signal).then(setState, () => {
      /* aborted: the picker is gone */
    })
  }, [])
  useEffect(() => {
    const ctl = new AbortController()
    load(ctl.signal)
    return () => ctl.abort()
  }, [load])

  function retry() {
    setState(null)
    load()
  }

  async function insert(app: MountedApp, pickedScreen?: string) {
    const canvasId = useStore.getState().canvas?.id
    if (!canvasId || busy) return
    const preset = MOUNT_SCREEN_PRESETS.find((p) => p.id === presetId)
    setBusy(app.mountUrl)
    setInsertError(null)
    try {
      await insertMountedScreen(canvasId, app, { screen: pickedScreen ?? screen, preset })
      onClose()
    } catch {
      setInsertError(`Couldn’t insert ${app.app} / ${app.branch}. Check that you can edit this canvas, then try again.`)
      setBusy(null)
    }
  }

  return (
    <Modal size="md" onClose={onClose} data-testid="mounted-screen-picker">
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
            placeholder="Defaults to the branch’s first screen, or click a screen below"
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
        <ul className="mt-4 grid max-h-72 gap-1 overflow-y-auto" aria-label="Published app branches">
          {state.apps.map((app) => (
            <li
              key={app.mountUrl}
              data-testid="mounted-app-row"
              className="flex items-center gap-3 rounded-row px-3 py-2 hover:bg-paper-deep"
            >
              <div className="min-w-0 flex-1">
                <div data-testid="mounted-app-name" className="truncate text-copy font-medium text-ink">
                  {app.app} / {app.branch}
                </div>
                {app.updatedAt && (
                  <time dateTime={app.updatedAt} className="text-label text-ink-soft">
                    Updated {formatUpdated(app.updatedAt)}
                  </time>
                )}
                {app.screens.length > 0 && (
                  <ul aria-label={`Screens in ${app.app} / ${app.branch}`} className="mt-1 flex flex-wrap gap-1">
                    {app.screens.map((name) => (
                      <li key={name}>
                        <Button
                          data-testid="mounted-screen-chip"
                          size="sm"
                          disabled={busy !== null}
                          title={`Insert the ${name} screen`}
                          onClick={() => void insert(app, name)}
                        >
                          {name}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <Button
                data-testid="mounted-app-insert"
                variant="primary"
                size="sm"
                disabled={busy !== null}
                onClick={() => void insert(app)}
              >
                {busy === app.mountUrl ? 'Inserting…' : 'Insert'}
              </Button>
            </li>
          ))}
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
