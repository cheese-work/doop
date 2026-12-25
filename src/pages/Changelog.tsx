import { useEffect, useState } from 'react'
import {
  changelogTimeline,
  ictTime,
  markDeploys,
  parseChangelogData,
  type ChangelogData,
  type ChangelogDeploy,
  type ChangelogEntry,
  type ChangelogNotes,
} from '../../shared/changelog'
import { AppRail, railLayout } from '../components/AppRail'
import { Badge } from '../components/ui/badge'
import { DashContent, DashHeader, DashLayout, DashMain, DashSubtitle, DashTitle } from '../components/ui/dash'
import { EmptyState } from '../components/ui/empty-state'
import { Pressable } from '../components/ui/pressable'
import { Skeleton } from '../components/ui/skeleton'
import { useBuildInfo } from '../lib/buildInfo'
import { useLocale, useT } from '../lib/i18n'
import { cn } from '@/lib/utils'

const COMMIT_URL = 'https://github.com/cheese-work/doop/commit/'
const GROUPS = ['feat', 'improve', 'fix'] as const

type Marks = ReturnType<typeof markDeploys>

/** undefined while loading; null when this build carries no data (a missing file answers with the app's HTML) */
function useChangelogData() {
  const [data, setData] = useState<ChangelogData | null>()
  useEffect(() => {
    let mounted = true
    void fetch('/changelog.json')
      .then((res) => res.json())
      .then(parseChangelogData)
      .catch(() => null)
      .then((value) => {
        if (mounted) setData(value)
      })
    return () => {
      mounted = false
    }
  }, [])
  return data
}

const entryId = (e: ChangelogEntry) => `release-${e.kind === 'fork' ? e.day : `v${e.release.version}`}`

function useDayFormat() {
  const { locale } = useLocale()
  return (day: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(day))
}

export function Changelog() {
  const t = useT()
  const data = useChangelogData()
  const build = useBuildInfo()
  const entries = data ? changelogTimeline(data) : []
  const marks = markDeploys(data?.deploys ?? [], build?.commit)

  return (
    <DashLayout className={railLayout}>
      <AppRail active={null} />
      <DashMain className="[background:var(--paper)]">
        <DashHeader variant="bare" />
        <DashContent>
          <DashTitle>{t('changelog.title')}</DashTitle>
          <DashSubtitle>{t('changelog.subtitle')}</DashSubtitle>
          {data === undefined ? (
            <Skeleton shape="card" className="mt-6 max-w-[720px]" />
          ) : entries.length === 0 ? (
            <EmptyState
              className="mt-6"
              title={t('changelog.emptyTitle')}
              description={t('changelog.emptyDescription')}
            />
          ) : (
            <div className="mt-6 grid max-w-[960px] items-start gap-8 md:grid-cols-[180px_minmax(0,1fr)]">
              <ReleaseList entries={entries} />
              <div className="min-w-0">
                <RunningBuild />
                {entries.map((entry) => (
                  <Release key={entryId(entry)} entry={entry} marks={marks} />
                ))}
              </div>
            </div>
          )}
        </DashContent>
      </DashMain>
    </DashLayout>
  )
}

/** The commit and build time of the server answering this page. */
function RunningBuild() {
  const build = useBuildInfo()
  if (!build) return null
  const time = build.build.replace(/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)$/, '$1-$2-$3 $4:$5 ICT')
  return (
    <p className="mb-5 font-mono text-caption text-ink-faint">
      {build.commit === 'dev' ? (
        build.commit
      ) : (
        <a className="text-brand hover:underline" href={COMMIT_URL + build.commit} target="_blank" rel="noreferrer">
          {build.commit}
        </a>
      )}
      {' · '}
      {time}
    </p>
  )
}

/** Every release by month; a pick scrolls to it. Phones read the one column instead. */
function ReleaseList({ entries }: { entries: ChangelogEntry[] }) {
  const t = useT()
  const format = useDayFormat()
  const [picked, setPicked] = useState<string>()
  const current = picked ?? entryId(entries[0]!)
  return (
    <nav aria-label={t('changelog.allReleases')} className="sticky top-0 max-md:hidden">
      <p className="mb-2 text-caption font-medium text-ink-faint">{t('changelog.allReleases')}</p>
      {entries.map((entry, i) => {
        const id = entryId(entry)
        const month = entry.day.slice(0, 7)
        return (
          <div key={id}>
            {entries[i - 1]?.day.slice(0, 7) !== month && (
              <p className="mb-1 mt-3 text-caption text-ink-faint">
                {format(entry.day, { month: 'long', year: 'numeric' })}
              </p>
            )}
            <Pressable
              aria-current={current === id}
              className={cn(
                'flex gap-2 border-l-2 border-transparent px-2.5 py-1 text-body text-ink-soft hover:text-ink',
                current === id && 'border-ink font-medium text-ink',
              )}
              onClick={() => {
                setPicked(id)
                document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' })
              }}
            >
              <span className="w-5 font-mono text-ink-faint">{Number(entry.day.slice(8))}</span>
              {entry.kind === 'fork' ? t('changelog.fork') : `v${entry.release.version}`}
            </Pressable>
          </div>
        )
      })}
    </nav>
  )
}

function Release({ entry, marks }: { entry: ChangelogEntry; marks: Marks }) {
  const t = useT()
  const format = useDayFormat()
  const fork = entry.kind === 'fork'
  const date = format(entry.day, { dateStyle: 'long' })
  return (
    <section id={entryId(entry)} className="border-b border-line-soft pb-6 pt-5 first-of-type:pt-0">
      <p className="flex items-center gap-2 text-caption text-ink-faint">
        <Badge tone="outline">{t(fork ? 'changelog.fork' : 'changelog.upstream')}</Badge>
        {!fork && date}
      </p>
      <h2 className="mb-3 mt-1 text-title font-semibold">{fork ? date : `v${entry.release.version}`}</h2>
      {entry.kind === 'fork' ? (
        entry.deploys.map((deploy) => <Deploy key={deploy.sha} deploy={deploy} marks={marks} />)
      ) : (
        <Notes notes={entry.release.notes} />
      )}
    </section>
  )
}

function Deploy({ deploy, marks }: { deploy: ChangelogDeploy; marks: Marks }) {
  const t = useT()
  const live = deploy.sha === marks.live
  const previous = deploy.sha === marks.previous
  const noted = GROUPS.some((group) => deploy.notes[group].length > 0)
  return (
    <div
      data-state={live ? 'live' : previous ? 'previous' : 'older'}
      className={cn(
        'mb-3 rounded-row border-l-4 px-3.5 py-2.5',
        live ? 'border-success bg-success/10' : previous ? 'border-brand bg-brand/10' : 'border-line bg-sub',
      )}
    >
      <p className="flex flex-wrap items-center gap-2 font-mono text-caption text-ink-soft">
        <span className="break-all">{deploy.label ?? deploy.sha.slice(0, 8)}</span>
        <span className="text-ink-faint">{ictTime(deploy.at)} ICT</span>
        {live && <Badge tone="success">{t('changelog.live')}</Badge>}
        {previous && <Badge tone="brand">{t('changelog.previous')}</Badge>}
      </p>
      {noted && <Notes notes={deploy.notes} />}
      {deploy.unnoted > 0 && (
        <p className="mt-2 text-label text-ink-faint">{t('changelog.unnoted', { count: deploy.unnoted })}</p>
      )}
    </div>
  )
}

function Notes({ notes }: { notes: ChangelogNotes }) {
  const t = useT()
  return GROUPS.filter((group) => notes[group].length > 0).map((group) => (
    <div key={group} className="mt-2.5">
      <h3 className="mb-1 text-caption font-medium text-ink-faint">{t(`changelog.${group}`)}</h3>
      <ul className="list-disc space-y-1 pl-4 text-copy text-ink [overflow-wrap:anywhere]">
        {notes[group].map((note, i) => (
          <li key={i}>{note}</li>
        ))}
      </ul>
    </div>
  ))
}
