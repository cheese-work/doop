import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* RC-148 Option A (Cheese, 21 Dec): cut only duplicate watcher starts and unrelated CLA comment runners. Every PR edit
   keeps the full suite, so a failed base change cannot keep stale green required checks through a later edit or push. */
const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '')
const code = (s: string) => s.replace(/^\s*#.*$/gm, '')
const ci = read('.github/workflows/ci.yml')
const cla = read('.github/workflows/cla.yml')
const REQUIRED = ['commit-message', 'typecheck', 'lint', 'build', 'tests']

// A GitHub expression, evaluated the way Actions does for the shapes used here: a missing property is null, and `&&`
// and `||` return an operand. The test values share one case, so `==` maps to `===`.
function evaluate(expr: string, name: string, event: Record<string, unknown>): unknown {
  const js = expr
    .replace(/^\$\{\{|\}\}$/g, '')
    .replace(/github\.event_name/g, 'name')
    .replace(/github\.event((?:\.[a-z_]+)+)/g, (_m, p: string) => `event${p.replace(/\./g, '?.')}`)
    .replace(/==/g, '===')
    .replace(/!===/g, '!==')
  return new Function('name', 'event', `return (${js})`)(name, event)
}
const jobBody = (wf: string, job: string) =>
  new RegExp(`^ {2}${job}:\\n([\\s\\S]*?)(?=^ {2}[a-z][a-z0-9-]*:\\n|(?![\\s\\S]))`, 'm').exec(wf)?.[1] ?? ''
const jobIf = (wf: string, job: string) => /^ {4}if: (.*)$/m.exec(jobBody(wf, job))?.[1] ?? 'true'

describe('every PR edit and push still runs the full suite under the five required names (RC-148 Option A)', () => {
  it('ci.yml runs on title, body and base edits as well as opened, synchronize and reopened', () => {
    expect(ci).toMatch(/^ {2}pull_request:\n(?: {4}#.*\n)* {4}types: \[opened, synchronize, reopened, edited\]$/m)
  })

  it('ci.yml publishes all five required names, and no edit or push can skip one', () => {
    expect(read('scripts/doop-branch-unify.mjs')).toContain(
      "CONTEXTS = ['commit-message', 'typecheck', 'lint', 'build', 'tests']",
    )
    for (const name of REQUIRED) expect(jobBody(ci, name), name).not.toBe('')
    const base = { changes: { base: { ref: { from: 'main' } } } }
    for (const event of [{ action: 'edited', ...base }, { action: 'edited' }, { action: 'synchronize' }]) {
      for (const name of REQUIRED.filter((n) => n !== 'tests'))
        expect(Boolean(evaluate(jobIf(ci, name), 'pull_request', event)), `${name} ${event.action}`).toBe(true)
    }
    // `tests` stands for the shards; it skips only when they were cancelled by a newer run, which publishes it again.
    expect(jobIf(ci, 'tests')).toBe("${{ !cancelled() && needs.test.result != 'cancelled' }}")
  })

  // RC-268 keeps a PR's group per merge ref and gives a push run one per workflow and commit; tests/ciConcurrency.test.ts
  // evaluates the group for each kind of run.
  it('a newer edit or push supersedes the run in flight on the same merge ref, never a different workflow', () => {
    expect(ci).toMatch(
      /concurrency:\n {2}group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event_name == 'pull_request' && github\.ref \|\| github\.sha \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/,
    )
  })

  it('adds no metadata-only workflow and no dispatch of the suite', () => {
    expect(existsSync('.github/workflows/pr-metadata.yml')).toBe(false)
    expect(existsSync('.github/actions/merge-new-base')).toBe(false)
    expect(code(ci)).not.toMatch(/workflow_dispatch/)
  })
})

describe('CLA: every PR event runs; only unrelated comments start no runner (RC-148)', () => {
  const cond = jobIf(cla, 'cla-assistant')
  const pr = (author: string, sender: string) => ({
    pull_request: { user: { login: author } },
    sender: { login: sender },
  })
  const runs = (name: string, event: Record<string, unknown>) => Boolean(evaluate(cond, name, event))

  it('keeps every PR event type, the assistant, its allowlist, its signature store and no step condition', () => {
    expect(cla).toMatch(/pull_request_target:\n {4}types: \[opened, closed, synchronize, reopened, ready_for_review\]/)
    expect(cla).toContain('uses: contributor-assistant/github-action@v2.6.1')
    expect(cla).toContain('allowlist: kgoedecke,bot*,*[bot],Claude*')
    expect(cla).toContain("branch: 'cla-signatures'")
    expect(cla).not.toMatch(/^ {8}if:/m)
  })

  it.each([
    ['a first-time human PR', 'new-person', 'new-person'],
    ['a human push to a bot PR', 're-cheese-dev[bot]', 'congvc-dev'],
    ['a bot PR that carries a human commit, synced by the bot', 're-cheese-dev[bot]', 're-cheese-dev[bot]'],
    ['a bot PR opened by another bot', 'c00-multicado[bot]', 'congvc-bot-x99[bot]'],
  ])('pull_request_target from %s runs', (_n, author, sender) => {
    expect(runs('pull_request_target', pr(author, sender))).toBe(true)
  })

  it.each([
    ['recheck', true],
    ['I have read the CLA Document and I hereby sign the CLA', true],
    ['LGTM', false],
    ['recheck please', false],
    ['', false],
  ])('a %j comment: runs=%s', (body, want) => {
    expect(runs('issue_comment', { comment: { body }, issue: { pull_request: {} } })).toBe(want)
  })
})
