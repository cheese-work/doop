import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* RC-268. `image.yml` runs `ci.yml` as a reusable workflow, and a called workflow's `github` context is the caller's
   (`github.workflow` is 'Image', `github.event_name` 'push'). With `group: ci-${{ github.ref }}` the standalone CI push
   run and every Image run's `ci` shared one group on cheese/main; a group keeps one running and one pending run, so
   rapid merges cancelled pending Image runs (50746195253, 50746111251) and left those SHAs with no image. Standalone CI
   pushes may keep sharing one group per ref (one running, one pending); Image runs must not.
   The group and cancel values are read from the files and evaluated for each run, so a rewrite that collides again
   fails here, whatever its spelling. */
const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
const image = readFileSync('.github/workflows/image.yml', 'utf8')

/* The workflow-level `concurrency:` block of a workflow file. */
function concurrency(wf: string): { group: string; cancel: string } {
  const block = /^concurrency:\n((?: {2}.*\n)+)/m.exec(wf)?.[1] ?? ''
  const group = /^ {2}group: (.+)$/m.exec(block)?.[1]
  const cancel = /^ {2}cancel-in-progress: (.+)$/m.exec(block)?.[1]
  if (!group || !cancel) throw new Error('no workflow-level concurrency group and cancel-in-progress')
  return { group, cancel }
}

type Ctx = { workflow: string; event_name: string; ref: string; sha: string; run_id: string }
/* Evaluates the `${{ }}` parts of a value for one run. Only `github.*` atoms, string literals, `==`, `!=`, `&&`,
   `||`, `!` and parentheses occur in these files; their GitHub semantics match JavaScript's for strings and booleans. */
function render(value: string, github: Ctx): string {
  return value.replace(/\$\{\{(.*?)\}\}/g, (_m, expr: string) => {
    if (/[^\w\s.'=!&|()/-]/.test(expr)) throw new Error(`unsupported expression: ${expr}`)
    const js = expr
      .replace(/github\.(\w+)/g, (_a, k: string) => {
        if (!(k in github)) throw new Error(`unknown atom github.${k}`)
        return JSON.stringify(github[k as keyof Ctx])
      })
      .replace(/!=/g, '!==')
      .replace(/([^!=])==/g, '$1===')
    // oxlint-disable-next-line typescript/no-implied-eval -- evaluates the workflow's own ${{ }} expression to test it
    return String(new Function(`return (${js})`)())
  })
}

const MAIN = 'refs/heads/cheese/main'
const merges = ['1'.repeat(40), '2'.repeat(40), '3'.repeat(40)]
const runs = merges.flatMap((sha, i) => [
  { who: `CI push ${i + 1}`, github: { workflow: 'CI', event_name: 'push', ref: MAIN, sha, run_id: `10${i}` } },
  { who: `Image ci ${i + 1}`, github: { workflow: 'Image', event_name: 'push', ref: MAIN, sha, run_id: `20${i}` } },
])

describe('CI concurrency: Image is never cancelled by rapid merges (RC-268)', () => {
  const { group, cancel } = concurrency(ci)

  it('three rapid merges: each Image ci gets its own group, shared with no other Image and no standalone CI run', () => {
    const imageGroups = runs.filter((r) => r.github.workflow === 'Image').map((r) => render(group, r.github))
    const ciGroups = runs.filter((r) => r.github.workflow === 'CI').map((r) => render(group, r.github))
    expect(new Set(imageGroups).size, imageGroups.join('\n')).toBe(merges.length)
    for (const g of imageGroups) expect(ciGroups, g).not.toContain(g)
  })

  it('no push run cancels another: cancel-in-progress is false for every push run', () => {
    for (const r of runs) expect(render(cancel, r.github), r.who).toBe('false')
  })

  it('a dispatched Image run of a SHA does not share a group with that SHA’s CI push run', () => {
    const sha = merges[0] ?? ''
    const push = render(group, { workflow: 'CI', event_name: 'push', ref: MAIN, sha, run_id: '1' })
    const dispatch = render(group, { workflow: 'Image', event_name: 'workflow_dispatch', ref: MAIN, sha, run_id: '2' })
    expect(dispatch).not.toBe(push)
  })

  it('the called ci never waits on its caller: its group differs from the Image group', () => {
    const imageGroup = concurrency(image).group
    for (const r of runs.filter((x) => x.github.workflow === 'Image'))
      expect(render(group, r.github)).not.toBe(render(imageGroup, r.github))
  })

  it('Image keeps one group per merge, never cancelled', () => {
    const { group: g, cancel: c } = concurrency(image)
    const imageRuns = runs.filter((x) => x.github.workflow === 'Image')
    expect(new Set(imageRuns.map((r) => render(g, r.github))).size).toBe(merges.length)
    for (const r of imageRuns) expect(render(c, r.github)).toBe('false')
  })

  it('a new push to the same PR still supersedes the run in flight', () => {
    const pr = (sha: string, run_id: string) => ({
      workflow: 'CI',
      event_name: 'pull_request',
      ref: 'refs/pull/287/merge',
      sha,
      run_id,
    })
    const a = pr('4'.repeat(40), '301')
    const b = pr('5'.repeat(40), '302')
    expect(render(group, a)).toBe(render(group, b))
    expect(render(cancel, a)).toBe('true')
    const other = { ...a, ref: 'refs/pull/288/merge' }
    expect(render(group, other)).not.toBe(render(group, a))
  })
})
