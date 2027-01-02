import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* CHE-5550 (train S7, plan CHE-5474 C-7). `yaml` is only a transitive dependency, so assert on the text: each
   check names a property the plan requires of the watcher. RC-273 removed the 15-minute freshness watcher
   (cd-freshness-watch.yml, 307 of 338 runs red); cd-live-revision.yml is the one freshness check (cdLegacyCut.test.ts).
   The decisions themselves are tested in cdWatch.test.ts. */
const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '')
const live = read('.github/workflows/cd-live-revision.yml')
const [watch = '', publication = ''] = live.split('\n  record-live:')
const noComments = (s: string) => s.replace(/^\s*#.*$/gm, '')

describe('cd-live-revision.yml (C-7.2)', () => {
  it('exists, is classified scheduled, and runs on a schedule only', () => {
    expect(live).not.toBe('')
    expect(live).toMatch(/^# ci-policy: class=scheduled$/m)
    expect(live).toMatch(/schedule:\s*\n\s*- cron: '/)
    expect(noComments(live)).not.toMatch(/workflow_dispatch|pull_request|push:|merge_group/)
  })

  it('runs hosted and compares an artifact produced by the read-only C00 job', () => {
    expect(watch).toContain('runs-on: ubuntu-latest')
    expect(live).not.toMatch(/cheese-c00-deploy|DOOP_C00_HOST/)
    expect(live).toContain('node scripts/cd-watch.mjs live')
    const d2 = read('.github/workflows/cd-deploy.yml')
    const observe = d2.split('\n  observe-live:')[1] ?? ''
    expect(observe).toContain('needs: evidence')
    expect(observe).toContain('continue-on-error: true')
    expect(observe).toContain('runs-on: [self-hosted, cheese-c00-deploy]')
    expect(observe).toContain('github.event.workflow_run.head_repository.full_name == github.repository')
    expect(observe).toContain('github.event.repository.default_branch')
    expect(observe).toContain('ref: ${{ github.sha }}')
    expect(observe).toContain('DOOP_C00_HOST: ${{ vars.DOOP_C00_HOST }}')
    expect(observe).toContain('name: c00-live-observation')
    expect(observe).not.toMatch(/secrets\.|: write\b/)
    expect(d2).not.toMatch(/needs:.*observe-live/)
  })

  it('holds a full clone, so the live SHA can be placed against the last deployed SHA', () => {
    expect(live).toMatch(/fetch-depth: 0/)
  })

  it('is read only: contents and actions read, no deploy secret, no build', () => {
    expect(watch).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*actions: read/)
    expect(noComments(watch)).not.toMatch(/secrets\.|docker (build|push)|build-push-action|actions: write/)
  })

  it('may read the deployment record: deployments read', () => {
    expect(watch).toMatch(/permissions:[\s\S]*\n\s*deployments: read/)
  })

  it('reads the switch from the repo variable', () => {
    expect(live).toMatch(/DOOP_DEPLOY_TRAIN: \$\{\{ vars\.DOOP_DEPLOY_TRAIN \}\}/)
  })

  it('passes the advisory alarm switch, read from the repo variable (RC-148)', () => {
    expect(live).toMatch(/DOOP_CD_WATCH_ALARM: \$\{\{ vars\.DOOP_CD_WATCH_ALARM \}\}/)
  })
})

describe('D2 records each confirmed deploy durably (the last successful D2 SHA outlives artifacts and skipped runs)', () => {
  const d2 = read('.github/workflows/cd-deploy.yml')
  const evidence = d2.split('\n  evidence:')[1]?.split('\n  observe-live:')[0] ?? ''

  it('the evidence job writes the deployment record with the workflow token, hosted, after the evidence', () => {
    expect(evidence).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*deployments: write/)
    expect(evidence).toContain('node scripts/cd-watch.mjs record deploy-evidence.json')
    expect(evidence).toMatch(/GH_TOKEN: \$\{\{ github\.token \}\}/)
    expect(evidence.indexOf('cd-watch.mjs record')).toBeGreaterThan(evidence.indexOf('deploy-evidence.mjs'))
    expect(evidence).toMatch(/runs-on: ubuntu-latest/)
  })

  it('publishes on a GitHub-hosted runner using the C00 observation (RC-732)', () => {
    expect(publication).toContain('needs: live-revision')
    expect(publication).toContain('runs-on: ubuntu-latest')
    expect(publication).toMatch(/^ {4}if: .*vars\.CD_RECORD_LIVE == 'true'/m)
    expect(
      publication
        .match(/^ {4}permissions:\n([\s\S]*?)^ {4}steps:/m)?.[1]
        ?.trim()
        .split(/\s*\n\s*/),
    ).toEqual(['contents: read', 'actions: read', 'deployments: write'])
    expect(publication).toContain('CD_RECORD_LIVE: ${{ vars.CD_RECORD_LIVE }}')
    expect(publication).toContain('node scripts/cd-watch.mjs record-live')
    expect(publication).toContain('actions/download-artifact@v4')
    expect(publication).toContain('name: live-evidence')
    expect(publication).toContain("github.ref == format('refs/heads/{0}', github.event.repository.default_branch)")
    expect(publication).toContain('deployments: write')
    // Watcher records stay in evidence; only the new publication job gains write permission.
    expect(d2.match(/deployments: write/g)).toHaveLength(1)
    expect(d2).not.toContain('record-live:')
    expect(watch).not.toMatch(/: write\b/)
  })

  it('can read later D2 runs, and the steps it reads there exist under those names (RC-732)', () => {
    expect(evidence).toMatch(/\n {6}actions: read\n/)
    expect(d2).toMatch(/\n {6}- name: Apply\n {8}id: apply\n/)
    expect(d2).toMatch(/\n {6}- name: Roll back by digest\n {8}id: rollback\n/)
  })
})

describe('the watcher ships before the switch', () => {
  it('the workflow does not turn the train on', () => {
    expect(noComments(live)).not.toMatch(/DOOP_DEPLOY_TRAIN:\s*['"]?on\b/)
  })

  it('the deploy README names the watcher and makes a green scheduled run of it a precondition of the switch', () => {
    const readme = read('deploy/cd/README.md')
    expect(readme).toContain('cd-live-revision.yml')
    expect(readme).toMatch(/before .*DOOP_DEPLOY_TRAIN.*on/is)
  })
})
