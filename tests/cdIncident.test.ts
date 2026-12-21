import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs without types
import { incidentAlarm, incidentKey, mainRedVerdict, reportIncident } from '../scripts/cd-incident.mjs'

/* RC-258: the CD freshness watch failed 187 of 200 runs, every 15 min, with one unchanged alarm (the deploy marker
   suspended). An incident now fails the watch once and is filed on one GitHub issue; the same incident again keeps the
   run green until something changes. */

interface Issue {
  number: number
  state: 'open' | 'closed'
  title: string
  body: string
  labels: { name: string }[]
  comments: string[]
}

/** A `gh api` that answers the issue calls cd-incident.mjs makes, from memory. */
function fakeGitHub({ failOn }: { failOn?: RegExp } = {}) {
  const issues: Issue[] = []
  const calls: string[] = []
  const gh = (args: string[], input?: string): string => {
    const line = args.join(' ')
    calls.push(line)
    if (failOn?.test(line)) throw new Error(`gh ${line} failed: exit 1; stderr: HTTP 502`)
    const route = args.find((a) => a.startsWith('repos/')) ?? ''
    const method = args.includes('-X') ? args[args.indexOf('-X') + 1] : 'GET'
    const body = input ? JSON.parse(input) : {}
    const one = /issues\/(\d+)(\/comments)?$/.exec(route)
    if (method === 'GET' && route.includes('/issues?')) {
      const label = /labels=([^&]+)/.exec(route)?.[1]
      return JSON.stringify(issues.filter((i) => i.state === 'open' && i.labels.some((l) => l.name === label)))
    }
    if (method === 'POST' && route.endsWith('/issues')) {
      const issue: Issue = {
        number: issues.length + 1,
        state: 'open',
        title: body.title,
        body: body.body,
        labels: body.labels.map((name: string) => ({ name })),
        comments: [],
      }
      issues.push(issue)
      return JSON.stringify(issue)
    }
    const issue = one && issues.find((i) => i.number === Number(one[1]))
    if (issue && method === 'POST' && one[2]) {
      issue.comments.push(body.body)
      return '{}'
    }
    if (issue && method === 'PATCH') {
      Object.assign(issue, body)
      return JSON.stringify(issue)
    }
    throw new Error(`fake gh: unsupported ${line}`)
  }
  return { gh, issues, calls }
}

const repo = 'cheese-work/doop'
const suspended = (mins: number, candidate = 'aabf606') => ({
  action: 'alarm',
  alarm: true,
  reason: `candidate ${candidate} is ahead of the last successful D2 0ddd43e, ${mins} min after the slot (limit 90); the D2 gate skipped (suspended): Cheese must lift the marker, no dispatch`,
  diagnosis: { step: 'marker', reason: 'the deploy marker is suspended', owner: 'Cheese' },
})
const run = (n: number) => ({ runUrl: `https://github.com/${repo}/actions/runs/${n}`, nowIso: '2026-12-21T07:00:00Z' })

describe('the CD freshness watch fails once per incident, then stays green (RC-258)', () => {
  it('files the first alarm and fails; the same alarm 15 min later is a warning on the same issue', () => {
    const github = fakeGitHub()
    const first = incidentAlarm({ gh: github.gh, repo, source: 'freshness', out: suspended(453), ...run(1) })
    expect(first.loud).toBe(true)
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]!.labels).toEqual([{ name: 'cd-incident' }])
    expect(github.issues[0]!.body).toContain('the deploy marker is suspended')
    expect(github.issues[0]!.body).toContain('Cheese')

    const again = incidentAlarm({ gh: github.gh, repo, source: 'freshness', out: suspended(468), ...run(2) })
    expect(again).toMatchObject({ loud: false, issue: 1 })
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]!.comments).toEqual([])
    expect(github.issues[0]!.body).toContain('actions/runs/2')
  })

  it('fails again when the incident changes (a new candidate), on the same issue with one comment', () => {
    const github = fakeGitHub()
    incidentAlarm({ gh: github.gh, repo, source: 'freshness', out: suspended(453), ...run(1) })
    const moved = incidentAlarm({ gh: github.gh, repo, source: 'freshness', out: suspended(20, 'f85af43'), ...run(3) })
    expect(moved).toMatchObject({ loud: true, issue: 1 })
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]!.comments).toHaveLength(1)
    expect(github.issues[0]!.comments[0]).toContain('f85af43')
  })

  it('closes the issue on a clean run, and a later alarm opens a new one and fails', () => {
    const github = fakeGitHub()
    incidentAlarm({ gh: github.gh, repo, source: 'freshness', out: suspended(453), ...run(1) })
    reportIncident({ gh: github.gh, repo, source: 'freshness', entry: null, ...run(4) })
    expect(github.issues[0]!.state).toBe('closed')
    const next = incidentAlarm({ gh: github.gh, repo, source: 'freshness', out: suspended(100), ...run(5) })
    expect(next).toMatchObject({ loud: true, issue: 2 })
  })

  it('a clean run with nothing filed writes nothing', () => {
    const github = fakeGitHub()
    reportIncident({ gh: github.gh, repo, source: 'freshness', entry: null, ...run(1) })
    expect(github.calls.filter((c) => c.includes('-X'))).toEqual([])
  })

  it('keeps the issue open while another source still has an incident on it', () => {
    const github = fakeGitHub()
    incidentAlarm({ gh: github.gh, repo, source: 'freshness', out: suspended(453), ...run(1) })
    const red = mainRedVerdict('CI', [
      { conclusion: 'failure', head_sha: 'b'.repeat(40), html_url: 'https://x/2' },
      { conclusion: 'failure', head_sha: 'a'.repeat(40), html_url: 'https://x/1' },
    ])
    reportIncident({ gh: github.gh, repo, source: 'main:CI', entry: red.entry!, ...run(6) })
    reportIncident({ gh: github.gh, repo, source: 'freshness', entry: null, ...run(7) })
    expect(github.issues).toHaveLength(1)
    expect(github.issues[0]!.state).toBe('open')
    expect(github.issues[0]!.body).toContain('CI failed 2 times in a row')
    expect(github.issues[0]!.body).not.toContain('deploy marker')
  })

  it('fails closed: an issue it cannot read or write leaves the alarm loud (the error fails the run)', () => {
    const github = fakeGitHub({ failOn: /issues\?/ })
    expect(() => incidentAlarm({ gh: github.gh, repo, source: 'freshness', out: suspended(453), ...run(1) })).toThrow(
      /HTTP 502/,
    )
  })
})

describe('incidentKey', () => {
  it('is the same incident whatever the minutes, and whether or not it is past 90 min', () => {
    const early = { ...suspended(0), reason: suspended(0).reason.replace(', 0 min after the slot (limit 90)', '') }
    expect(incidentKey(suspended(453))).toBe(incidentKey(suspended(468)))
    expect(incidentKey(suspended(453))).toBe(incidentKey(early))
    expect(incidentKey(suspended(453))).not.toBe(incidentKey(suspended(453, 'f85af43')))
  })
})

describe('mainRedVerdict: cheese/main CI or Image failing 2 times in a row', () => {
  const r = (conclusion: string, n: number) => ({ conclusion, head_sha: `${n}`.repeat(40), html_url: `https://x/${n}` })
  it('files on two failures in a row, skipping cancelled and skipped runs', () => {
    const v = mainRedVerdict('Image', [r('failure', 3), r('cancelled', 2), r('failure', 1)])
    expect(v.action).toBe('file')
    expect(v.entry).toMatchObject({ key: 'main:Image' })
    expect(v.entry!.detail).toContain('https://x/3')
  })
  it('waits on one failure, and clears on a success', () => {
    expect(mainRedVerdict('CI', [r('failure', 2), r('success', 1)]).action).toBe('wait')
    expect(mainRedVerdict('CI', [r('success', 2), r('failure', 1)]).action).toBe('clear')
  })
})

describe('main-red-issue.yml', () => {
  const yml = readFileSync('.github/workflows/main-red-issue.yml', 'utf8')
  const body = yml.replace(/^\s*#.*$/gm, '')
  it('runs on finished CI and Image runs, for pushes to the default branch only', () => {
    expect(yml).toMatch(/^# ci-policy: class=scheduled/)
    expect(body).toMatch(/workflow_run:\s*\n\s*workflows: \['CI', 'Image'\]\s*\n\s*types: \[completed\]/)
    expect(body).toContain("github.event.workflow_run.event == 'push'")
    expect(body).toContain('github.event.workflow_run.head_branch == github.event.repository.default_branch')
    expect(body).toContain('node scripts/cd-incident.mjs main-red')
  })
  it('starts only for cheese/main runs and acts only on a success or a failure (RC-319)', () => {
    // PR runs of CI no longer create a skipped run; cancelled and skipped runs change nothing in cd-incident.mjs.
    expect(body).toMatch(/types: \[completed\]\s*\n\s*branches: \[cheese\/main\]\n/)
    expect(body).toContain(
      "(github.event.workflow_run.conclusion == 'success' || github.event.workflow_run.conclusion == 'failure')",
    )
  })
  it('uses the workflow token with issues write and nothing else written', () => {
    expect(body).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*actions: read\s*\n\s*issues: write\n/)
    expect(body).toMatch(/GH_TOKEN: \$\{\{ github\.token \}\}/)
    expect(body).not.toMatch(/secrets\./)
  })
})
