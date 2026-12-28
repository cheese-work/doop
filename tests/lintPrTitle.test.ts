import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const passes = (title: string, author: string) =>
  spawnSync('bash', ['scripts/ci/lint-pr-title.sh'], {
    env: { ...process.env, PR_TITLE: title, PR_AUTHOR: author },
  }).status === 0

const bump = 'chore(deps): Bump nodemailer from 9.0.6 to 10.6.10'

describe('lint-pr-title', () => {
  it("passes Dependabot's capitalised and lowercase titles", () => {
    expect(passes(bump, 'dependabot[bot]')).toBe(true)
    expect(passes('ci(deps): bump the actions group with 17 updates', 'dependabot[bot]')).toBe(true)
  })

  it('still fails the same title from anyone else', () => {
    expect(passes(bump, 'congvc-dev')).toBe(false)
  })

  it('still fails other bad titles, from Dependabot too', () => {
    expect(passes('chore(deps): Update everything', 'dependabot[bot]')).toBe(false)
    expect(passes('Bump nodemailer', 'dependabot[bot]')).toBe(false)
    expect(passes('fixed stuff', 'congvc-dev')).toBe(false)
  })
})
