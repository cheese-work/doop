import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* The CLA check run must be re-created whenever a PR is reopened or marked ready, not only on open and push:
   a `recheck` comment runs on the default branch and cannot attach a check run to the PR head. */
const WORKFLOW = readFileSync('.github/workflows/cla.yml', 'utf8')

describe('the CLA workflow file', () => {
  it('fires on pull_request_target for opened, closed, synchronize, reopened and ready_for_review', () => {
    const m = /pull_request_target:\s*\n\s*types: \[([^\]]*)\]/.exec(WORKFLOW)
    expect(m).not.toBeNull()
    const types = m![1]!.split(',').map((t) => t.trim())
    expect(types.sort()).toEqual(['closed', 'opened', 'ready_for_review', 'reopened', 'synchronize'])
  })
  it('still answers recheck and sign comments', () => {
    expect(WORKFLOW).toMatch(/issue_comment:\s*\n\s*types: \[created\]/)
  })
})
