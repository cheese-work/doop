import { useEffect, useState } from 'react'
import { api, type GithubBinding } from '../lib/api'
import { useT } from '../lib/i18n'
import { cn } from '../lib/utils'
import { timeAgo } from '../lib/time'
import { BranchIcon, ClockIcon, CommitIcon, GithubIcon } from './ui/icons'

/** How often an open canvas re-reads its bound branch head (RC-282). */
const BINDING_POLL_MS = 60_000

/** The server's read error as words that name the problem and the retry: an
 *  outage (5xx) apart from a refusal (a missing branch, a revoked token). */
function readError(error: string, t: ReturnType<typeof useT>): string {
  const status = /\b([1-5]\d\d)\b/.exec(error)?.[1]
  if (!status) return t('canvas.repoUnreadable')
  return status.startsWith('5') ? t('canvas.repoUnavailable', { status }) : t('canvas.repoRefused', { status })
}

/** The canvas's GitHub repo/branch binding, as the Layers panel's footer:
 *  repo@branch, the short head SHA with when Doop last checked it, and when a
 *  repo import last landed (no row until one does). It sits in the panel, not
 *  the canvas bar, which has no room to spare at laptop widths. Shows nothing
 *  when no repo is connected or the viewer may not see the connections.
 *  Layout A of the approved design (canvas adlL0H0xq0 v1797850027692): a row
 *  per value, each led by its glyph so the text shares one lane, and long
 *  names wrap rather than being cut. */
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
  /* no sync row until an import has landed: there is nothing to report (RC-344) */
  const synced = binding.lastSyncedAt ? t('canvas.repoSynced', { when: timeAgo(binding.lastSyncedAt) }) : null
  const row = 'flex min-w-0 items-baseline gap-1.5'
  const glyph = 'flex-none self-start mt-0.5'
  return (
    <footer
      data-testid="repo-binding"
      className="grid flex-none gap-0.5 border-t border-line-soft px-3.5 py-2 text-label text-ink-soft wrap-anywhere"
      title={[where, binding.sha, checked, synced, binding.error].filter(Boolean).join('\n')}
    >
      <div className={cn(row, 'text-ink')} data-binding-row="repo">
        <GithubIcon size="rail" className={glyph} />
        <span className="min-w-0 font-medium" data-binding-repo>
          {binding.repo}
        </span>
      </div>
      <div className={row} data-binding-row="branch">
        <BranchIcon size="rail" className={glyph} />
        <span className="min-w-0 font-mono" data-binding-branch>
          {binding.branch}
        </span>
      </div>
      <div className={row} data-binding-row="head">
        <CommitIcon size="rail" className={glyph} />
        <span className="font-mono font-medium text-ink" data-binding-sha>
          {binding.sha ? binding.sha.slice(0, 7) : '—'}
        </span>
        <span className="min-w-0" data-binding-checked>
          {checked}
        </span>
      </div>
      {synced && (
        <div className={row} data-binding-row="synced">
          <ClockIcon size="rail" className={glyph} />
          <span className="min-w-0" data-binding-synced>
            {synced}
          </span>
        </div>
      )}
      {binding.error && (
        <div data-binding-error className="pt-0.5 pl-5 text-warning-ink">
          {readError(binding.error, t)}
        </div>
      )}
    </footer>
  )
}
