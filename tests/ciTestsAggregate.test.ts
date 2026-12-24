import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* The `tests` aggregate is the required check. A cancelled run (a newer push
   or PR edit replaced it) must not leave a stale FAILURE CheckRun on the SHA
   (CHE-13176), while a failed or skipped shard must still fail it. The job is
   evaluated from the workflow text, so the test follows the real condition. */
const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
const job = /^ {2}tests:\n([\s\S]*?)(?=^ {2}[a-z][a-z0-9-]*:\n|(?![\s\S]))/m.exec(ci)?.[1] ?? ''
const cond = /^ {4}if: (.*)$/m.exec(job)?.[1] ?? ''
const run = /- run: (.*)$/m.exec(job)?.[1] ?? ''

const conclusion = (result: string, workflowCancelled: boolean) => {
  const expr = cond
    .replace(/^\$\{\{|\}\}$/g, '')
    .replace(/always\(\)/g, 'true')
    .replace(/cancelled\(\)/g, String(workflowCancelled))
    .replace(/needs\.test\.result/g, JSON.stringify(result))
  // oxlint-disable-next-line typescript/no-implied-eval -- evaluates the workflow's own ${{ }} expression to test it
  if (!new Function(`return (${expr})`)()) return 'skipped'
  const cmd = run.replace(/\$\{\{ needs\.test\.result \}\}/g, result)
  return spawnSync('sh', ['-c', cmd]).status === 0 ? 'success' : 'failure'
}

describe('ci tests aggregate', () => {
  it('keeps the required job name', () => {
    expect(job).not.toBe('')
    expect(ci.split('\n')[0]).toBe('# ci-policy: class=pr-validation')
  })
  it.each([
    ['success', false, 'success'],
    ['failure', false, 'failure'],
    ['skipped', false, 'failure'],
    ['cancelled', false, 'skipped'],
    ['cancelled', true, 'skipped'],
    ['failure', true, 'skipped'],
  ])('shard result %s (workflow cancelled=%s) -> %s', (result, wfCancelled, want) => {
    expect(conclusion(result, wfCancelled)).toBe(want)
  })
})
