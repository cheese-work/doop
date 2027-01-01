import { useEffect, useState } from 'react'
import { mountSlug, publishedBuildOf, type MountedApp } from '../../shared/mountApps'
import { pageMountLabel, samePageMount } from '../../shared/mountPages'
import type { PageMount } from '../../shared/types'
import { api } from '../lib/api'
import { loadMountedApps } from '../lib/mountedScreens'
import { Button } from './ui/button'
import { BranchIcon, PageIcon, WorkflowIcon } from './ui/icons'
import { Input } from './ui/input'

interface Choice {
  source: Pick<PageMount, 'app' | 'branch'>
  build?: MountedApp
}

export function usePageMounts(canvasId: string, connected: boolean, hasMounts: boolean) {
  const [state, setState] = useState<{ choices: Choice[]; bound?: boolean; error?: string }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!connected) return
    const controller = new AbortController()
    void api
      .githubBuildChoices(canvasId)
      .catch(() => undefined)
      .then(async (result) => {
        const repo = result?.choices
        if (controller.signal.aborted) return
        if (!repo && !hasMounts) {
          setState({ choices: [] })
          return
        }
        const index = await loadMountedApps(fetch, controller.signal)
        if (controller.signal.aborted) return
        const apps = index.status === 'ok' ? index.apps : []
        const choices: Choice[] = apps.map((build) => ({ source: { app: build.app, branch: build.branch }, build }))
        if (repo) {
          const repoName = mountSlug(repo.repo.split('/').at(-1) ?? repo.repo)
          const app = apps.find((item) => repoName === item.app || repoName.startsWith(`${item.app}-`))?.app ?? repoName
          for (const { name: branch } of repo.branches) {
            const source = { app, branch }
            const build = publishedBuildOf(apps, repo.repo, branch)
            const existing = choices.find((choice) => samePageMount(choice.source, source))
            if (existing) existing.source = source
            else choices.push({ source, build })
          }
        }
        setState({ choices, bound: !!repo, error: index.status === 'error' ? index.message : undefined })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [canvasId, connected, hasMounts, attempt])
  return {
    choices: state?.choices ?? [],
    bound: !!state?.bound,
    error: state?.error,
    loading: !state,
    retry() {
      setState(undefined)
      setAttempt((n) => n + 1)
    },
  }
}

export function AddMountPage({
  mounts,
  connected,
  onCancel,
  onBlank,
  onCreate,
}: {
  mounts: ReturnType<typeof usePageMounts>
  connected: boolean
  onCancel(): void
  onBlank(): Promise<boolean>
  onCreate(mount: PageMount, name: string): Promise<boolean>
}) {
  const [kind, setKind] = useState<PageMount['kind']>()
  const [app, setApp] = useState('')
  const [branch, setBranch] = useState('')
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const apps = [...new Set(mounts.choices.map((choice) => choice.source.app))]
  const selectedApp = app || (apps.length === 1 ? apps[0] : '')
  const branches = mounts.choices.filter(({ source }) => source.app === selectedApp)
  const current = branches.find(({ source }) => source.branch === branch)
  const filtered = branches.filter(({ source }) => source.branch.toLowerCase().includes(query.trim().toLowerCase()))

  async function save(action: () => Promise<boolean>) {
    setBusy(true)
    setFailed(false)
    try {
      setFailed(!(await action()))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      data-branch-navigation
      className="grid gap-1 pb-1 text-label"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation()
          onCancel()
        } else if (e.target instanceof HTMLInputElement) e.stopPropagation()
      }}
    >
      <div className="flex items-center justify-between pl-2">
        <span>{kind === 'branch' ? 'Add branch page' : kind === 'flow' ? 'Add custom flow' : 'Add page'}</span>
        <Button variant="bare" className="min-h-11" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {!kind ? (
        <>
          <Button variant="bare" className="min-h-11 justify-start" onClick={() => setKind('branch')}>
            <BranchIcon />
            Branch page
          </Button>
          <Button variant="bare" className="min-h-11 justify-start" onClick={() => setKind('flow')}>
            <WorkflowIcon />
            Custom flow
          </Button>
          <Button
            variant="bare"
            className="min-h-11 justify-start"
            disabled={!connected || busy}
            onClick={() => void save(onBlank)}
          >
            <PageIcon />
            Blank page
          </Button>
        </>
      ) : (
        <form
          className="grid gap-1"
          onSubmit={(e) => {
            e.preventDefault()
            if (current && connected && !busy && (kind === 'branch' || name.trim())) {
              const mount = { ...current.source, kind }
              void save(() => onCreate(mount, kind === 'flow' ? name.trim() : pageMountLabel(mount)))
            }
          }}
        >
          {kind === 'flow' && (
            <Input
              className="min-h-11"
              aria-label="Page name"
              placeholder="Page name"
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
          <div role="group" aria-label="App" className="flex flex-wrap gap-1">
            {apps.map((entry) => (
              <Button
                key={entry}
                variant="bare"
                type="button"
                className="min-h-11 aria-pressed:bg-paper-deep"
                aria-pressed={selectedApp === entry}
                onClick={() => {
                  setApp(entry)
                  setBranch('')
                  setQuery('')
                }}
              >
                {entry.toUpperCase()}
              </Button>
            ))}
          </div>
          <Input
            className="min-h-11"
            aria-label="Search branches"
            placeholder="Search branches"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div role="group" aria-label="Branches" className="max-h-36 overflow-auto">
            {!filtered.length && <p role="status">No matching branches</p>}
            {filtered.map(({ source, build }) => (
              <Button
                key={source.branch}
                type="button"
                variant="bare"
                className="min-h-11 w-full justify-start whitespace-normal text-left aria-pressed:bg-paper-deep"
                aria-pressed={branch === source.branch}
                onClick={() => setBranch(source.branch)}
              >
                {source.branch}
                {!build && ' · No build'}
              </Button>
            ))}
          </div>
          <Button
            type="submit"
            className="min-h-11"
            disabled={!connected || busy || !current || (kind === 'flow' && !name.trim())}
          >
            {kind === 'flow' ? 'Create flow' : 'Open branch page'}
          </Button>
        </form>
      )}
      {mounts.loading && <p role="status">Loading branches…</p>}
      {current && !current.build && <p role="status">No build yet. The page can open before its first build.</p>}
      {!connected && <p role="status">Offline. Reconnect to save a page.</p>}
      {failed && <p role="alert">Couldn’t save the page. Try again.</p>}
      {mounts.error && (
        <Button variant="bare" onClick={mounts.retry}>
          Retry loading branches
        </Button>
      )}
    </div>
  )
}
