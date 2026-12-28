import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '..')
const workflow = readFileSync(path.join(root, '.github/workflows/cd-live-revision.yml'), 'utf8')
const command = workflow.split('      - name: Record the live deployment')[1]?.match(/^ {8}run: (.+)$/m)?.[1]

function git(dir, ...args) {
  const result = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
  expect(result.status, result.stderr).toBe(0)
  return result.stdout.trim()
}

describe('hosted record-live opt-in (RC-732)', () => {
  // Execute the workflow's actual command outside its Actions condition. Use a
  // real git ancestry check in a disposable repo and stub GitHub I/O only.
  function run(flag, offBranch = false) {
    const dir = mkdtempSync(path.join(tmpdir(), 'live-flag-'))
    try {
      git(dir, 'init', '-q')
      const head = git(root, 'rev-parse', 'HEAD')
      const objects = git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'objects')
      writeFileSync(path.join(dir, '.git/objects/info/alternates'), objects + '\n')
      mkdirSync(path.join(dir, '.git/refs/remotes/origin/cheese'), { recursive: true })
      writeFileSync(path.join(dir, '.git/refs/remotes/origin/cheese/main'), head + '\n')
      const sha = offBranch ? 'c'.repeat(40) : head
      const at = (minute) => new Date(Date.now() - minute * 60_000).toISOString()
      const posted = path.join(dir, 'posted')
      writeFileSync(posted, '')
      const artifactDir = path.join(dir, 'doop-live-observation')
      mkdirSync(artifactDir)
      writeFileSync(
        path.join(artifactDir, 'live-evidence.json'),
        JSON.stringify({ schema: 1, ok: true, revision: sha, observed_at: at(1), run_id: 7, run_attempt: 2 }),
      )
      const jobs = [
        {
          name: 'deploy',
          conclusion: 'success',
          run_attempt: 1,
          completed_at: at(21),
          steps: [{ name: 'Apply', conclusion: 'success', completed_at: at(22) }],
        },
        { name: 'readback-confirm', conclusion: 'success', run_attempt: 1, completed_at: at(5), steps: [] },
      ]
      const runs = [
        {
          id: 11,
          head_branch: 'cheese/main',
          status: 'completed',
          created_at: at(23),
          updated_at: at(4),
        },
      ]
      const evidence = {
        schema: 1,
        run_id: '11',
        run_attempt: '1',
        outcome: 'confirmed',
        candidate_sha: sha,
        digest: 'sha256:' + 'd'.repeat(64),
      }
      const gh = path.join(dir, 'gh')
      writeFileSync(
        gh,
        `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const route = args.find((a) => a.startsWith('repos/')) ?? ''
if (args.includes('POST')) {
  fs.appendFileSync(${JSON.stringify(posted)}, args.includes('--input') ? fs.readFileSync(0, 'utf8') : args.join(' '))
  console.log('{"id":7}')
} else if (args[0] === 'run' && args[1] === 'download' && args[2] === '11') {
  fs.writeFileSync(args[args.indexOf('--dir') + 1] + '/deploy-evidence.json', ${JSON.stringify(JSON.stringify(evidence))})
} else if (route.includes('/jobs?') && args.includes('--paginate') && args.includes('--slurp')) {
  console.log(JSON.stringify([{ jobs: ${JSON.stringify(jobs)} }]))
} else if (route.includes('cd-deploy.yml/runs?')) {
  console.log(JSON.stringify({ workflow_runs: route.endsWith('page=1') ? ${JSON.stringify(runs)} : [] }))
} else if (route.endsWith('deployments?environment=live&per_page=30')) {
  console.log('[]')
} else {
  throw new Error('unexpected gh call: ' + args.join(' '))
}
`,
      )
      chmodSync(gh, 0o755)
      expect(command).toBeTruthy()
      const shell = command.replace('scripts/cd-watch.mjs', JSON.stringify(path.join(root, 'scripts/cd-watch.mjs')))
      const result = spawnSync('/bin/bash', ['-e', '-c', shell], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
          RUNNER_TEMP: dir,
          REPO: 'o/r',
          GITHUB_RUN_ID: '7',
          GITHUB_RUN_ATTEMPT: '2',
          ...(flag === undefined ? {} : { CD_RECORD_LIVE: flag }),
        },
      })
      expect(result.status, result.stdout + result.stderr).toBe(0)
      return { posted: readFileSync(posted, 'utf8'), sha }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it.each([undefined, '', 'false', 'off', '1', 'TRUE', 'True', ' true', 'true '])('writes nothing for %s', (flag) => {
    expect(run(flag).posted).toBe('')
  })

  it('writes a full SHA and success with exact true and trusted evidence', () => {
    const { posted, sha } = run('true')
    expect(posted).toContain(`"ref":"${sha}"`)
    expect(posted).toContain('"environment":"live"')
    expect(posted).toContain('state=success')
  })

  it('writes nothing for a well-formed SHA outside cheese/main', () => {
    expect(run('true', true).posted).toBe('')
  })
})
