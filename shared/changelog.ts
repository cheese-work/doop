/** /changelog: the data `scripts/changelog-data.mjs` writes to `public/changelog.json` when the image is built,
 *  and how the page reads it. The browser never asks GitHub for any of it. */

export interface ChangelogNotes {
  feat: string[]
  improve: string[]
  fix: string[]
}

export interface ChangelogDeploy {
  /** full commit that was deployed */
  sha: string
  /** build label, known only for the image that carries this file */
  label: string | null
  /** ISO time the deploy was confirmed (the build time for this image) */
  at: string
  notes: ChangelogNotes
  unnoted: number
  /** the next deploy in the list is known to be the one that ran before this one */
  previousKnown?: boolean
}

interface ChangelogRelease {
  version: string
  /** YYYY-MM-DD */
  date: string
  notes: ChangelogNotes
}

export interface ChangelogData {
  deploys: ChangelogDeploy[]
  releases: ChangelogRelease[]
}

export type ChangelogEntry =
  | { kind: 'fork'; day: string; deploys: ChangelogDeploy[] }
  | { kind: 'upstream'; day: string; release: ChangelogRelease }

export function parseChangelogData(raw: unknown): ChangelogData | null {
  const data = raw as Partial<ChangelogData> | null
  if (!Array.isArray(data?.deploys) || !Array.isArray(data.releases)) return null
  return { deploys: data.deploys, releases: data.releases }
}

/* sv-SE writes dates as YYYY-MM-DD HH:mm */
const ict = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' })

export const ictTime = (iso: string): string => ict.format(new Date(iso))

/** LIVE is the deploy the running server reports (`/api/version` commit), PREVIOUS the one before it.
 *  An unknown commit (dev, or a build without this file's deploy) marks nothing, and PREVIOUS is left out when
 *  a deploy this file does not know may have run in between. */
export function markDeploys(deploys: ChangelogDeploy[], commit: string | undefined) {
  const live = commit && commit !== 'dev' ? deploys.findIndex((d) => d.sha.startsWith(commit)) : -1
  return { live: deploys[live]?.sha, previous: deploys[live]?.previousKnown ? deploys[live + 1]?.sha : undefined }
}

/** Our deploys grouped by ICT day, interleaved with upstream releases, newest first. */
export function changelogTimeline({ deploys, releases }: ChangelogData): ChangelogEntry[] {
  const days = new Map<string, ChangelogDeploy[]>()
  for (const deploy of deploys) {
    const day = ictTime(deploy.at).slice(0, 10)
    days.set(day, [...(days.get(day) ?? []), deploy])
  }
  const entries: ChangelogEntry[] = [
    ...[...days].map(([day, list]) => ({ kind: 'fork' as const, day, deploys: list })),
    ...releases.map((release) => ({ kind: 'upstream' as const, day: release.date, release })),
  ]
  /* a stable sort: on a shared day our deploys stay above the upstream release */
  return entries.sort((a, b) => b.day.localeCompare(a.day))
}
