import { useState } from 'react'
import type { InstallationAccount } from '@/lib/api'
import { useT } from '@/lib/i18n'
import { Button } from './ui/button'
import { ChoiceList, ChoiceRow } from './ui/choice-list'
import { GithubIcon } from './ui/icons'
import { Note } from './ui/note'
import { SearchField } from './ui/search-field'

/** The repo picker after GitHub: one group per account the App sits on, the
 *  way to add another account, and where to change what each one shares. */
export function GithubRepoPicker({
  canvasId,
  accounts,
  connected,
  busy,
  onConnect,
  onRefresh,
  onForget,
}: {
  canvasId: string
  accounts: InstallationAccount[]
  /** `owner/repo` of what the canvas already has, left out of the list */
  connected: string[]
  busy: boolean
  onConnect: (fullName: string) => void
  onRefresh: () => void
  /** set when the sign-in is remembered: drop it */
  onForget?: () => void
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string | null>(null)
  const wanted = query.trim().toLowerCase()
  const taken = new Set(connected.map((repo) => repo.toLowerCase()))
  const groups = accounts.map((a) => ({
    ...a,
    shown: a.repos.filter((r) => !taken.has(r.fullName.toLowerCase()) && r.fullName.toLowerCase().includes(wanted)),
  }))
  const visible = wanted ? groups.filter((g) => g.shown.length) : groups

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-caption text-ink-faint">{t('canvas.pickRepo')}</span>
        {/* same tab: GitHub returns here with a fresh list */}
        <Button size="sm" asChild>
          <a href={`/api/canvases/${canvasId}/github/app/install`}>{t('canvas.connectAccount')}</a>
        </Button>
      </div>
      <SearchField
        type="search"
        aria-label={t('canvas.filterRepos')}
        placeholder={t('canvas.filterRepos')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {visible.map((group) => {
        const name = group.account || t('canvas.unnamedAccount')
        const headingId = `github-account-${group.installationId}`
        return (
          <section
            key={group.installationId}
            aria-labelledby={headingId}
            className="flex flex-col gap-1.5"
            data-testid="github-account"
          >
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h3 id={headingId} className="text-body font-medium text-ink">
                {name}
              </h3>
              <span className="text-caption text-ink-faint">
                {t(group.organization ? 'canvas.organisation' : 'canvas.personalAccount')} ·{' '}
                {t(group.allRepos ? 'canvas.accessAll' : 'canvas.accessSelected')}
              </span>
              {group.manageUrl && (
                <Button variant="bare" size="inline" className="ml-auto text-ink-faint" asChild>
                  <a href={group.manageUrl} target="_blank" rel="noreferrer">
                    {t('canvas.changeAccess')}
                  </a>
                </Button>
              )}
            </div>
            {group.shown.length ? (
              <ChoiceList>
                {group.shown.map((r) => (
                  <ChoiceRow
                    key={r.fullName}
                    icon={<GithubIcon width={13} height={13} className="text-ink-faint" />}
                    title={r.fullName.slice(r.fullName.indexOf('/') + 1)}
                    description={r.private ? t('canvas.private') : undefined}
                    trailing={
                      <span className="text-label">
                        {t(busy && picked === r.fullName ? 'canvas.connecting' : 'canvas.connect')}
                      </span>
                    }
                    disabled={busy}
                    onClick={() => {
                      setPicked(r.fullName)
                      onConnect(r.fullName)
                    }}
                  />
                ))}
              </ChoiceList>
            ) : (
              <Note>{t(group.repos.length ? 'canvas.allConnected' : 'canvas.noRepos')}</Note>
            )}
          </section>
        )
      })}
      {!visible.length && <Note>{t('canvas.noMatch')}</Note>}
      <Note>{t('canvas.missingRepo')}</Note>
      {/* asks GitHub again rather than re-reading the pass: a change made in
          the other tab is only in a new one */}
      <Button
        variant="bare"
        size="inline"
        className="self-start text-ink-faint"
        disabled={busy}
        onClick={() => {
          setPicked(null)
          onRefresh()
        }}
      >
        {t('canvas.refreshRepos')}
      </Button>
      {onForget && (
        <Button variant="bare" size="inline" className="self-start text-ink-faint" disabled={busy} onClick={onForget}>
          {t('canvas.disconnectGithub')}
        </Button>
      )}
    </div>
  )
}
