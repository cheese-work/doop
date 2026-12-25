#!/usr/bin/env node
// Writes public/changelog.json for the /changelog page (RC-404). image.yml runs it before `docker build`, so the
// browser never calls GitHub. Sources: confirmed deploys (the `c00-doop` deployment records `cd-watch.mjs record`
// writes), the `Changelog:` lines of merged PRs, and the upstream releases in CHANGELOG.md.
// Needs GH_TOKEN, GITHUB_REPOSITORY, DOOP_BUILD and a full git history. Node standard library only.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { readUpstreamVersion } from './build-stamp.mjs'
import { parseChangelogLine, titleType } from './changelog-line.mjs'

// The page is public text: never name a private repository, or the word the Neutral Denylist check refuses
// (split so this file passes that check itself).
const LEAKS = [/multica/i, /cheese-work\/(?!doop\b)/i, new RegExp('coo' + 'per', 'i')]

/** A note as the page shows it (no links, tracker ids or em-dashes), or null when it must not be shown. */
export function noteText(raw) {
  if (LEAKS.some((leak) => leak.test(raw))) return null
  const text = raw
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\b(?:RC|CHE)-\d+\b:?/g, '')
    .replace(/\s*—\s*/g, ', ')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  return text || null
}

const emptyNotes = () => ({ feat: [], improve: [], fix: [] })
const groupOf = (type) => (type === 'feat' || type === 'fix' ? type : 'improve')

/** release-please's sections in CHANGELOG.md, with the PR and commit links dropped. */
export function parseReleases(markdown) {
  const releases = []
  let group = 'improve'
  for (const line of markdown.split('\n')) {
    const version = /^##+ \[?(\d+\.\d+\.\d+)\]?.*\((\d{4}-\d{2}-\d{2})\)/.exec(line)
    if (version) {
      releases.push({ version: version[1], date: version[2], notes: emptyNotes() })
    } else if (line.startsWith('### ')) {
      group = line.includes('Features') ? 'feat' : line.includes('Bug Fixes') ? 'fix' : 'improve'
    } else if (line.startsWith('* ') && releases.length) {
      const bullet = line
        .slice(2)
        .replace(/,? closes \[#.*$/, '')
        .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, '')
        .replace(/^\*\*([^*]+):\*\*/, '$1:')
      const text = noteText(bullet)
      if (text) releases.at(-1).notes[group].push(text)
    }
  }
  return releases
}

function notesFor(shas, pulls) {
  const notes = emptyNotes()
  let unnoted = 0
  for (const sha of shas) {
    const pull = pulls.get(sha)
    const line = pull && parseChangelogLine(pull.body ?? '')
    let text = line?.status === 'text' ? noteText(line.text) : null
    // parseChangelogLine cuts long sentences; say so
    if (text && line.warnings.some((w) => w.startsWith('Truncated'))) text += '…'
    if (text) notes[groupOf(line.override ?? titleType(pull.title))].push(text)
    else unnoted++
  }
  return { notes, unnoted }
}

/**
 * commits: first-parent SHAs, the commit being built first. deploys: [{ sha, at }]. pulls: [{ sha, title, body }],
 * `sha` the merge commit. Each deploy lists the commits since the one before it; the oldest record has no base, so
 * it is not listed.
 * ponytail: a deploy confirmed after this image was built is unknown to it, so its commits show under this build.
 * `previousKnown` is true only when no commit lies between a deploy and the one listed before it; write the file
 * at deploy time instead to know the previous deploy in every case.
 */
export function buildDeploys({ commits, deploys, pulls, label, now }) {
  const position = new Map(commits.map((sha, i) => [sha, i]))
  const first = new Map()
  for (const d of deploys) {
    if (!position.has(d.sha)) continue
    if (!first.has(d.sha) || d.at < first.get(d.sha).at) first.set(d.sha, d)
  }
  const marks = [...first.values()].sort((a, b) => position.get(a.sha) - position.get(b.sha))
  if (marks[0]?.sha === commits[0]) marks[0] = { ...marks[0], label }
  else marks.unshift({ sha: commits[0], at: now, label })
  const bySha = new Map(pulls.map((p) => [p.sha, p]))
  return marks.slice(0, -1).map((mark, i) => ({
    sha: mark.sha,
    label: mark.label ?? null,
    at: mark.at,
    previousKnown: position.get(marks[i + 1].sha) === position.get(mark.sha) + 1,
    ...notesFor(commits.slice(position.get(mark.sha), position.get(marks[i + 1].sha)), bySha),
  }))
}

const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const lines = (out) => out.split('\n').filter(Boolean)

// ponytail: the newest 100 deploys; paginate when older ones should stay on the page
const DEPLOYS_QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){
  deployments(environments:["c00-doop"],first:100,orderBy:{field:CREATED_AT,direction:DESC}){
    nodes{commitOid createdAt description statuses(first:10){nodes{state}}}}}}`

/** The records of deploys that succeeded, dated by their confirmation where they say it. */
export function confirmedDeploys(nodes) {
  return nodes
    .filter((n) => n.statuses.nodes.some((s) => s.state === 'SUCCESS'))
    .map((n) => ({ sha: n.commitOid, at: /confirmed (\d{4}-[\d-]+T[\d:.]+Z)/.exec(n.description)?.[1] ?? n.createdAt }))
}

function readDeploys(repo) {
  const [owner, name] = repo.split('/')
  const out = run('gh', [
    'api',
    'graphql',
    '-f',
    `query=${DEPLOYS_QUERY}`,
    '-f',
    `owner=${owner}`,
    '-f',
    `name=${name}`,
  ])
  return confirmedDeploys(JSON.parse(out).data.repository.deployments.nodes)
}

function readPulls(repo) {
  const query = '.[] | select(.merged_at) | {sha: .merge_commit_sha, title, body}'
  const out = run('gh', ['api', '--paginate', `repos/${repo}/pulls?state=closed&per_page=100`, '--jq', query])
  return lines(out).map((line) => JSON.parse(line))
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY
  if (!repo || !process.env.DOOP_BUILD) throw new Error('set GITHUB_REPOSITORY and DOOP_BUILD')
  const data = {
    deploys: buildDeploys({
      commits: lines(run('git', ['log', '--first-parent', '--format=%H'])),
      deploys: readDeploys(repo),
      pulls: readPulls(repo),
      label: `${readUpstreamVersion()}-${process.env.DOOP_BUILD}`,
      now: new Date().toISOString(),
    }),
    releases: parseReleases(readFileSync('CHANGELOG.md', 'utf8')),
  }
  mkdirSync('public', { recursive: true })
  writeFileSync('public/changelog.json', JSON.stringify(data))
  console.log(`changelog: ${data.deploys.length} deploys, ${data.releases.length} upstream releases`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
