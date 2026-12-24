import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/* RC-273 (CHE-13435 Batch 2C): two pieces of V1 CD friction are cut out of doop for good.
   1. The 15-minute `cd-freshness-watch.yml` watcher (307 of 338 runs red) is gone; `cd-live-revision.yml` is the one
      freshness check, and the X99 timer that only dispatched the removed watcher is gone with it.
   2. The lift no longer reads a V1 Multica decision. RC-339: nor does it wait for a GitHub Environment approval, which
      a private repo on GitHub Team cannot enforce (`doop-lift` has no protection rules): the owner dispatching the run
      is the authorization. Nothing in the CD workflows, the deploy scripts or deploy/cd may name the Multica decision
      API again. */
const files = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir).flatMap((n) => {
        const p = join(dir, n)
        return statSync(p).isDirectory() ? files(p) : [p]
      })
    : []
const CD = [
  ...readdirSync('.github/workflows')
    .filter((f) => /^cd-.*\.ya?ml$/.test(f))
    .map((f) => `.github/workflows/${f}`),
  ...readdirSync('scripts')
    .filter((f) => /^(deploy-|cd-).*\.mjs$/.test(f))
    .map((f) => `scripts/${f}`),
  ...files('deploy/cd'),
  '.context/RELEASE.md',
  '.context/TECHSTACK.md',
]

describe('RC-273: cd-freshness-watch.yml is gone', () => {
  it('the workflow and the X99 timer that dispatched it no longer exist', () => {
    expect(existsSync('.github/workflows/cd-freshness-watch.yml')).toBe(false)
    expect(existsSync('deploy/cd/watch-trigger')).toBe(false)
  })

  it('cd-live-revision.yml stays as the one freshness check', () => {
    expect(readFileSync('.github/workflows/cd-live-revision.yml', 'utf8')).toContain('node scripts/cd-watch.mjs live')
  })

  it('no workflow, deploy script, deploy/cd file or deploy doc points at the removed watcher', () => {
    for (const f of CD) expect(readFileSync(f, 'utf8'), f).not.toMatch(/cd-freshness-watch|watch-trigger/)
  })
})

describe('RC-273: zero V1 Multica decision API in doop CD', () => {
  const V1 =
    /\/api\/decisions|decision_id|DECISION_ID|DOOP_LIFT_APPROVER_ID|DECISION_READ_TOKEN|DOOP_LIFT_MULTICA|MULTICA_SERVER_URL|doop\.deploy_lift|Multica decision/

  it.each(CD)('%s names no V1 decision API, id, token or approver id', (f) => {
    expect(readFileSync(f, 'utf8')).not.toMatch(V1)
  })

  it('the lift is authorized by the owner dispatching it: no environment wait, no approvals read (RC-339)', () => {
    const deploy = readFileSync('.github/workflows/cd-deploy.yml', 'utf8')
    const admit = /^ {2}lift-admit:\n([\s\S]*?)(?=^ {2}[a-z][a-z0-9-]*:\n|(?![\s\S]))/m.exec(deploy)?.[1] ?? ''
    expect(admit).not.toMatch(/^ {4}environment:/m)
    expect(deploy).not.toContain('deploy-lift.mjs approve')
    expect(readFileSync('scripts/deploy-lift.mjs', 'utf8')).not.toContain('/approvals')
  })
})
