import { useEffect, useState } from 'react'
import { api, type GithubBinding } from '../lib/api'
import { useT } from '../lib/i18n'
import { timeAgo } from '../lib/time'
import { Badge } from './ui/badge'
import { GithubIcon } from './ui/icons'

/** How often an open canvas re-reads its bound branch head (RC-282). */
export const BINDING_POLL_MS = 60_000

/** The canvas's GitHub repo/branch binding in the canvas bar: repo@branch, the
 *  short head SHA and when Doop last read it. Shows nothing when the canvas has
 *  no repo connected or the viewer may not see its connections. */
export function RepoBinding({ canvasId }: { canvasId: string }) {
  const t = useT()
  const [binding, setBinding] = useState<GithubBinding | null>(null)

  useEffect(() => {
    let live = true
    const read = () => {
      if (document.visibilityState === 'hidden') return
      api
        .githubBinding(canvasId)
        .then((r) => live && setBinding(r.binding))
        .catch(() => live && setBinding(null))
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
  const synced = binding.checkedAt ? timeAgo(binding.checkedAt) : t('canvas.repoNeverSynced')
  const lines = [
    `${binding.repo}@${binding.branch}`,
    binding.sha ?? t('canvas.repoNoHead'),
    t('canvas.repoSynced', { when: synced }),
    binding.error,
  ]
  const title = lines.filter(Boolean).join('\n')
  return (
    <Badge
      tone={binding.error ? 'banned' : 'outline'}
      className="ml-1 max-md:hidden"
      title={title}
      data-testid="repo-binding"
    >
      <GithubIcon size={12} />
      <span className="max-w-[200px] truncate">{`${binding.repo}@${binding.branch}`}</span>
      <span className="font-mono">{binding.sha ? binding.sha.slice(0, 7) : '—'}</span>
      <span className="text-ink-faint">{t('canvas.repoSynced', { when: synced })}</span>
    </Badge>
  )
}
