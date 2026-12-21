import { useEffect, useState } from 'react'
import { api, type GithubBinding } from '../lib/api'
import { useT } from '../lib/i18n'
import { timeAgo } from '../lib/time'
import { GithubIcon } from './ui/icons'

/** How often an open canvas re-reads its bound branch head (RC-282). */
export const BINDING_POLL_MS = 60_000

/** The canvas's GitHub repo/branch binding, as the Layers panel's footer:
 *  repo@branch, the short head SHA with when Doop last checked it, and when a
 *  repo import last landed (never, until one does). It sits in the panel, not
 *  the canvas bar, which has no room to spare at laptop widths. Shows nothing
 *  when no repo is connected or the viewer may not see the connections. */
export function RepoBinding({ canvasId }: { canvasId: string }) {
  const t = useT()
  const [binding, setBinding] = useState<GithubBinding | null>(null)

  useEffect(() => {
    let live = true
    /* reads overlap (the poll, a focus): an answer older than one already
       shown is dropped, so a slow answer never brings back an older head */
    let issued = 0
    let shown = 0
    const read = () => {
      if (document.visibilityState === 'hidden') return
      const seq = ++issued
      const show = (next: GithubBinding | null) => {
        if (!live || seq < shown) return
        shown = seq
        setBinding(next)
      }
      /* inside the chain, so even a call that throws at once only hides the footer */
      Promise.resolve()
        .then(() => api.githubBinding(canvasId))
        .then((r) => show(r.binding))
        .catch(() => show(null))
    }
    read()
    const timer = window.setInterval(read, BINDING_POLL_MS)
    window.addEventListener('focus', read)
    return () => {
      live = false
      window.clearInterval(timer)
      window.removeEventListener('focus', read)
    }
  }, [canvasId])

  if (!binding) return null
  const where = `${binding.repo}@${binding.branch}`
  const checked = binding.checkedAt
    ? t('canvas.repoHeadChecked', { when: timeAgo(binding.checkedAt) })
    : t('canvas.repoNoHead')
  const synced = binding.lastSyncedAt
    ? t('canvas.repoSynced', { when: timeAgo(binding.lastSyncedAt) })
    : t('canvas.repoNeverSynced')
  return (
    <footer
      data-testid="repo-binding"
      className="flex-none border-t border-line-soft px-3.5 py-2 text-caption text-ink-soft"
      title={[where, binding.sha, checked, synced, binding.error].filter(Boolean).join('\n')}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-ink">
        <GithubIcon size={12} className="flex-none" />
        <span className="min-w-0 truncate" data-binding-repo>
          {binding.repo}
        </span>
      </div>
      <div className="mt-0.5 truncate font-mono" data-binding-branch>
        {binding.branch}
      </div>
      <div className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap">
        <span className="font-mono" data-binding-sha>
          {binding.sha ? binding.sha.slice(0, 7) : '—'}
        </span>
        <span data-binding-checked>{checked}</span>
      </div>
      <div data-binding-synced className="whitespace-nowrap">
        {synced}
      </div>
      {binding.error && (
        <div data-binding-error className="truncate text-warning-ink">
          {binding.error}
        </div>
      )}
    </footer>
  )
}
