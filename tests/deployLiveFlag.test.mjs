import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
const workflow = readFileSync(path.join(root, '.github/workflows/cd-deploy.yml'), 'utf8')
const step = workflow.split('      - name: Record the live deployment')[1]
const command =
  step.match(/ {8}run: (?!\|)(.+)/)?.[1] ??
  step
    .split('        run: |\n')[1]
    ?.split('\n')
    .map((line) => line.slice(10))
    .join('\n')
const sha = 'a'.repeat(40)

describe('D2 record-live opt-in (RC-732)', () => {
  // Execute the actual workflow shell even if its Actions condition were to allow it.
  // Stub only GitHub; the enabled control exercises the real record-live CLI.
  function run(flag) {
    const dir = mkdtempSync(path.join(tmpdir(), 'live-flag-'))
    try {
      const posted = path.join(dir, 'posted')
      writeFileSync(posted, '')
      writeFileSync(
        path.join(dir, 'deploy-evidence.json'),
        JSON.stringify({ outcome: 'confirmed', candidate_sha: sha }),
      )
      writeFileSync(
        path.join(dir, 'gh'),
        `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--input') || args.includes('POST')) {
  fs.appendFileSync(${JSON.stringify(posted)}, args.includes('--input') ? fs.readFileSync(0, 'utf8') : args.join(' '))
  console.log('{"id":7}')
} else if (args.some((arg) => arg.includes('/jobs?'))) {
  console.log(JSON.stringify({jobs:[{name:'readback-confirm',conclusion:'success',completed_at:'2026-12-26T08:20:00Z',steps:[]}]}))
} else {
  console.log(JSON.stringify({workflow_runs:args.some((arg) => arg.endsWith('&page=1')) ? [{id:100,created_at:'2026-12-26T08:00:00Z',updated_at:'2026-12-26T08:20:00Z'}] : []}))
}
`,
      )
      chmodSync(path.join(dir, 'gh'), 0o755)
      const script = command.replace('scripts/cd-watch.mjs', path.join(root, 'scripts/cd-watch.mjs'))
      const result = spawnSync('/bin/bash', ['-e', '-c', script], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
          REPO: 'o/r',
          GITHUB_RUN_ID: '100',
          ...(flag === undefined ? {} : { CD_RECORD_LIVE: flag }),
        },
      })
      expect(result.status, result.stdout + result.stderr).toBe(0)
      return readFileSync(posted, 'utf8')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it.each([undefined, '', 'false', 'off', '1', 'TRUE', 'True', ' true', 'true '])('writes nothing for %s', (flag) => {
    expect(run(flag)).toBe('')
  })

  it('explicit true records fresh SHA and success', () => {
    const posted = run('true')
    expect(posted).toContain(`"ref":"${sha}"`)
    expect(posted).toContain('"environment":"live"')
    expect(posted).toContain('state=success')
  })
})
