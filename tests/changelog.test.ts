import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script, no types
import { buildDeploys, confirmedDeploys, noteText, parseReleases } from '../scripts/changelog-data.mjs'
import { changelogTimeline, markDeploys, parseChangelogData, type ChangelogDeploy } from '../shared/changelog'

const pull = (sha: string, title: string, line?: string) => ({ sha, title, body: line ? `Changelog: ${line}` : '' })
const commits = ['c5aaaaaaaa', 'c4aaaaaaaa', 'c3aaaaaaaa', 'c2aaaaaaaa', 'c1aaaaaaaa']
const empty = { feat: [], improve: [], fix: [] }
const deploy = (sha: string, at: string): ChangelogDeploy => ({ sha, at, label: null, notes: empty, unnoted: 1 })

describe('buildDeploys', () => {
  const deploys = buildDeploys({
    commits,
    pulls: [
      pull('c5aaaaaaaa', 'feat(ui): a', 'People can do a.'),
      pull('c4aaaaaaaa', 'fix: b', 'B no longer breaks.'),
      pull('c3aaaaaaaa', 'chore: c', 'C is tidier.'),
      pull('c2aaaaaaaa', 'feat: d'),
    ],
    deploys: [
      { sha: 'c3aaaaaaaa', at: '2026-12-02T00:00:00Z' },
      { sha: 'c1aaaaaaaa', at: '2026-12-01T00:00:00Z' },
      { sha: 'c3aaaaaaaa', at: '2026-12-03T00:00:00Z' },
      { sha: 'gone', at: '2026-12-03T00:00:00Z' },
    ],
    label: '1.0.0-x',
    now: '2026-12-04T00:00:00Z',
  })

  it('groups the commits of each deploy by type, counting the ones without notes', () => {
    expect(deploys).toEqual([
      {
        sha: 'c5aaaaaaaa',
        label: '1.0.0-x',
        at: '2026-12-04T00:00:00Z',
        notes: { feat: ['People can do a.'], improve: [], fix: ['B no longer breaks.'] },
        unnoted: 0,
        previousKnown: false,
      },
      {
        sha: 'c3aaaaaaaa',
        label: null,
        at: '2026-12-02T00:00:00Z',
        notes: { feat: [], improve: ['C is tidier.'], fix: [] },
        unnoted: 1,
        previousKnown: false,
      },
    ])
  })

  it('claims no previous when a commit between two records may have been deployed after the image build', () => {
    const built = (shas: string[]) =>
      buildDeploys({
        commits,
        pulls: [],
        deploys: shas.map((sha) => ({ sha, at: '2026-12-01T00:00:00Z' })),
        label: 'x',
        now: '2026-12-04T00:00:00Z',
      })
    /* c4 is confirmed only after c5's image was built: the file does not know it */
    expect(markDeploys(built(['c3aaaaaaaa', 'c1aaaaaaaa']), 'c5aaaaaaaa').previous).toBeUndefined()
    expect(markDeploys(built(['c4aaaaaaaa', 'c1aaaaaaaa']), 'c5aaaaaaaa').previous).toBe('c4aaaaaaaa')
  })

  it('counts only deploys that succeeded, dated by their confirmation', () => {
    const node = (commitOid: string, state: string, description = '') => ({
      commitOid,
      description,
      createdAt: '2026-12-01T00:00:00Z',
      statuses: { nodes: [{ state: 'IN_PROGRESS' }, { state }] },
    })
    expect(
      confirmedDeploys([
        node('a', 'SUCCESS', 'confirmed 2026-12-01T00:05:00Z'),
        node('b', 'FAILURE'),
        node('c', 'SUCCESS'),
      ]),
    ).toEqual([
      { sha: 'a', at: '2026-12-01T00:05:00Z' },
      { sha: 'c', at: '2026-12-01T00:00:00Z' },
    ])
  })

  it('lists nothing without a recorded deploy, rather than the whole history', () => {
    expect(buildDeploys({ commits, pulls: [], deploys: [], label: 'x', now: 'now' })).toEqual([])
  })
})

describe('what the page may show', () => {
  it('drops private names and the denylisted word, and strips links and tracker ids', () => {
    expect(noteText('Works with Multica agents.')).toBeNull()
    expect(noteText('See cheese-work/private-thing.')).toBeNull()
    expect(noteText(`Adds the ${'Coo' + 'per'} bridge.`)).toBeNull()
    expect(noteText('Faster zoom (RC-12) — see [the docs](https://x.test/a) https://x.test/b .')).toBe(
      'Faster zoom, see the docs.',
    )
  })

  it('reads upstream releases without their PR and commit links', () => {
    const md = [
      '## [0.2.0](https://x.test) (2026-12-02)',
      '### Features',
      '* **auth:** add sign in ([#8](https://x.test/8)) ([ab](https://x.test/ab)), closes [#6](https://x.test/6)',
      '### Bug Fixes',
      '* stop a crash ([cd](https://x.test/cd))',
    ].join('\n')
    expect(parseReleases(md)).toEqual([
      {
        version: '0.2.0',
        date: '2026-12-02',
        notes: { feat: ['auth: add sign in'], improve: [], fix: ['stop a crash'] },
      },
    ])
  })

  it('keeps a sentence that uses the verb "closes"', () => {
    const md = [
      '## [0.2.0](https://x.test) (2026-12-02)',
      '### Bug Fixes',
      '* the menu closes on Escape ([cd](https://x.test/cd))',
      '* stop a crash, closes [#6](https://x.test/6)',
    ].join('\n')
    expect(parseReleases(md)[0].notes.fix).toEqual(['the menu closes on Escape', 'stop a crash'])
  })
})

describe('the page data', () => {
  const list = [
    { ...deploy('bbbbbbbbbb', '2026-12-02T18:00:00Z'), previousKnown: true },
    deploy('aaaaaaaaaa', '2026-12-01T00:00:00Z'),
  ]

  it('marks the running commit live and the one before it previous', () => {
    expect(markDeploys(list, 'bbbbbbbb')).toEqual({ live: 'bbbbbbbbbb', previous: 'aaaaaaaaaa' })
    expect(markDeploys(list, 'aaaaaaaa')).toEqual({ live: 'aaaaaaaaaa', previous: undefined })
    for (const unknown of ['dev', 'ffffffff', undefined])
      expect(markDeploys(list, unknown)).toEqual({ live: undefined, previous: undefined })
  })

  it('groups deploys by ICT day beside the upstream releases', () => {
    const releases = [{ version: '0.2.0', date: '2026-12-03', notes: empty }]
    expect(changelogTimeline({ deploys: list, releases }).map((e) => `${e.kind} ${e.day}`)).toEqual([
      'fork 2026-12-03',
      'upstream 2026-12-03',
      'fork 2026-12-01',
    ])
  })

  it('reads missing data as no data', () => {
    for (const raw of [null, {}, '<!doctype html>', { deploys: [] }]) expect(parseChangelogData(raw)).toBeNull()
  })
})
