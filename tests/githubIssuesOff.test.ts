import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'

/* RC-258: GitHub Issues is off on cheese-work/doop (`has_issues=false`); work is tracked in Multica. Every issue
   write there answers HTTP 410 "Issues has been disabled in this repository": the freshness watch failed 9 of 9 runs
   on it (21 Dec, 08:50 to 09:51 UTC), and so did `Main red issue` runs 50790021125 and 50793273216. A workflow that
   asks for issue writes can only fail here, so none may: not at the workflow level, not on a job, and not through
   `write-all`. */
type Workflow = { permissions?: unknown; jobs?: Record<string, { permissions?: unknown } | null> }

const writesIssues = (permissions: unknown): boolean =>
  permissions === 'write-all' ||
  (typeof permissions === 'object' &&
    permissions !== null &&
    (permissions as Record<string, unknown>).issues === 'write')

/** Every place in a workflow that asks for issue writes: `workflow` or `jobs.<id>`. */
function issueWriters(source: string): string[] {
  const wf = (parseYaml(source) ?? {}) as Workflow
  const jobs = Object.entries(wf.jobs ?? {})
  return [
    ...(writesIssues(wf.permissions) ? ['workflow'] : []),
    ...jobs.filter(([, job]) => writesIssues(job?.permissions)).map(([id]) => `jobs.${id}`),
  ]
}

describe('issueWriters', () => {
  it('finds issue writes in block, flow and quoted form, and write-all, at both levels', () => {
    expect(issueWriters('permissions:\n  issues: write\njobs: {}\n')).toEqual(['workflow'])
    expect(issueWriters('permissions: {issues: write}\n')).toEqual(['workflow'])
    expect(issueWriters('permissions: write-all\n')).toEqual(['workflow'])
    expect(
      issueWriters('jobs:\n  a:\n    permissions:\n      issues: "write"\n  b:\n    permissions: write-all\n'),
    ).toEqual(['jobs.a', 'jobs.b'])
  })

  it('lets read-only and commented-out permissions through', () => {
    expect(issueWriters('permissions:\n  issues: read\n  contents: write\n  # issues: write\n')).toEqual([])
    expect(issueWriters('permissions: read-all\njobs:\n  a:\n    permissions: {}\n  b:\n    runs-on: x\n')).toEqual([])
  })
})

const dir = '.github/workflows'
const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))

describe('GitHub Issues is off on this repository (RC-258)', () => {
  it.each(workflows)('%s asks for no issue writes', (f) => {
    expect(issueWriters(readFileSync(path.join(dir, f), 'utf8'))).toEqual([])
  })
})
