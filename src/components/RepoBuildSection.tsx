import type { BuildState, MountedApp } from '../../shared/mountApps'
import type { RepoBuild } from '../hooks/use-repo-build'
import { useT } from '../lib/i18n'
import type { PlainMessageKey } from '../lib/i18n'
import { Note } from './ui/note'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'

const STATE_LABEL: Record<BuildState, PlainMessageKey> = {
  queued: 'panels.buildQueued',
  building: 'panels.buildBuilding',
  ready: 'panels.buildReady',
  failed: 'panels.buildFailed',
}

/** Choose a branch or pull request of the canvas's repository and see where its build stands (RC-503). */
export function RepoBuildSection({ repo, published }: { repo: RepoBuild; published?: MountedApp }) {
  const t = useT()
  const { choices, targets, target, pick, status } = repo
  const built = status && status !== 'unreadable' ? status : undefined
  const sha = built?.sha?.slice(0, 7)
  const head = target.sha?.slice(0, 7)

  return (
    <section data-testid="repo-build" className="rounded-card shadow-ring mb-3 space-y-1.5 p-3">
      <div className="text-body font-medium">{t('panels.buildFrom', { repo: choices.repo })}</div>
      <Select value={target.value} onValueChange={pick}>
        <SelectTrigger size="sm" aria-label={t('panels.buildPick')} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {targets.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {choices.pullsError && <Note className="block">{t('panels.buildNoPulls')}</Note>}
      {status !== undefined && (
        <div data-testid="build-state" className="text-body">
          <span className={built?.state === 'failed' ? 'text-accent-ink font-medium' : 'font-medium'}>
            {status === 'unreadable'
              ? t('panels.buildUnreadable')
              : t(built ? STATE_LABEL[built.state] : 'panels.buildNever')}
          </span>
          {sha && <span className="text-ink-faint"> · {sha}</span>}
          {built?.stopped && <div>{t('panels.buildStopped')}</div>}
          {built?.reason && <div className="break-words">{built.reason}</div>}
          {head && head !== sha && <div className="text-ink-faint">{t('panels.buildHead', { sha: head })}</div>}
        </div>
      )}
      {!choices.builderConnected && (
        <Note className="block">
          {t('panels.buildNoBuilder')}{' '}
          {published
            ? t('panels.buildLastPublished', {
                build: [published.app, published.sha?.slice(0, 7)].filter(Boolean).join(' · '),
              })
            : t('panels.buildNothingPublished')}
        </Note>
      )}
    </section>
  )
}
