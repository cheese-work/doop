import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
const digest = 'sha256:' + 'd'.repeat(64)

describe('D2 record-live opt-in (RC-732)', () => {
  // Execute the actual workflow shell even if its Actions condition were to allow it.
  // Stub Docker and GitHub; use the real shell, flock and record-live CLI.
  function run(flag, race = false, options = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), 'live-flag-'))
    try {
      const posted = path.join(dir, 'posted')
      writeFileSync(posted, '')
      // Only these tools are visible. A host-installed gh cannot invalidate noGh.
      for (const tool of ['bash', 'dirname', 'flock', 'grep', 'cat', 'true']) {
        symlinkSync(`/usr/bin/${tool}`, path.join(dir, tool))
      }
      symlinkSync(process.execPath, path.join(dir, 'node'))
      if (!options.hang) symlinkSync('/usr/bin/timeout', path.join(dir, 'timeout'))
      writeFileSync(path.join(dir, 'served'), options.servedSha ?? sha)
      writeFileSync(
        path.join(dir, 'docker'),
        `#!/bin/bash
if ! flock -n "${dir}/lock" true; then :; else
  echo "readback outside deploy lock" >&2; exit 1
fi
case "$*" in
  *RepoDigests*) echo "ghcr.io/o/r@${options.servedDigest ?? digest}" ;;
  *Labels*) cat "${dir}/served" ;;
  *State.Running*) echo true ;;
  *State.Health*) echo "${options.health ?? 'healthy'}" ;;
  *Image*) echo image-id ;;
  *) exit 1 ;;
esac
`,
      )
      chmodSync(path.join(dir, 'docker'), 0o755)
      writeFileSync(
        path.join(dir, 'deploy-evidence.json'),
        JSON.stringify({ outcome: 'confirmed', candidate_sha: sha, digest, ...options.evidence }),
      )
      writeFileSync(
        path.join(dir, 'gh'),
        `#!/usr/bin/env node
const fs = require('node:fs')
const args = process.argv.slice(2)
const cp = require('node:child_process')
if (${Boolean(options.hang)}) setTimeout(() => {}, 10000)
if (${Boolean(options.raceOnWrite)} && args.includes('POST')) {
  if (cp.spawnSync('flock', ['-n', ${JSON.stringify(path.join(dir, 'lock'))}, 'true']).status === 0) {
    throw new Error('publication outside deploy lock')
  }
}
if (${race} && args.some((arg) => arg.includes('/jobs?'))) {
  const recovery = cp.spawnSync('flock', ['-n', ${JSON.stringify(path.join(dir, 'lock'))}, 'bash', '-c', 'echo ${'b'.repeat(40)} > "${dir}/served"'])
  fs.writeFileSync(${JSON.stringify(path.join(dir, 'recovery'))}, String(recovery.status))
}
if (args.includes('POST') && ${race}) {
  const served = fs.readFileSync(${JSON.stringify(path.join(dir, 'served'))}, 'utf8').trim()
  if (served !== ${JSON.stringify(sha)}) throw new Error('stale publication: recovery changed served SHA between history read and write')
}
if (args.includes('--input') || args.includes('POST')) {
  fs.appendFileSync(${JSON.stringify(posted)}, args.includes('--input') ? fs.readFileSync(0, 'utf8') : args.join(' '))
  console.log('{"id":7}')
} else if (args.some((arg) => arg.includes('/jobs?'))) {
  console.log(JSON.stringify({jobs:[{name:${JSON.stringify(options.evidence?.outcome === 'rolled_back' ? 'rollback' : 'readback-confirm')},conclusion:'success',completed_at:'2026-12-26T08:20:00Z',steps:[]}]}))
} else {
  console.log(JSON.stringify({workflow_runs:args.some((arg) => arg.endsWith('&page=1')) ? [{id:100,created_at:'2026-12-26T08:00:00Z',updated_at:'2026-12-26T08:20:00Z'}] : []}))
}
`,
      )
      chmodSync(path.join(dir, 'gh'), 0o755)
      if (options.hang) {
        writeFileSync(
          path.join(dir, 'timeout'),
          `#!/bin/bash
[ "$1" = --kill-after=10 ] && [ "$2" = 120 ] || exit 2
shift 2
exec /usr/bin/timeout --kill-after=1 0.2 "$@"
`,
        )
        chmodSync(path.join(dir, 'timeout'), 0o755)
      }
      if (options.noGh) rmSync(path.join(dir, 'gh'))
      const script = command
        .replace('scripts/cd-watch.mjs', path.join(root, 'scripts/cd-watch.mjs'))
        .replace('deploy/cd/c00.sh', path.join(root, 'deploy/cd/c00.sh'))
      const result = spawnSync('/bin/bash', ['-e', '-c', script], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 3000,
        env: {
          PATH: dir,
          REPO: 'o/r',
          C00_LOCK_FILE: path.join(dir, 'lock'),
          C00_STABLE_CHECKS: '1',
          GITHUB_RUN_ID: '100',
          ...(flag === undefined ? {} : { CD_RECORD_LIVE: flag }),
        },
      })
      expect(result.status, result.stdout + result.stderr).toBe(options.status ?? 0)
      if (options.stderr) expect(result.stderr).toContain(options.stderr)
      if (race) expect(readFileSync(path.join(dir, 'recovery'), 'utf8')).toBe('1')
      expect(spawnSync('flock', ['-n', path.join(dir, 'lock'), 'true']).status).toBe(0)
      return readFileSync(posted, 'utf8')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it.each([undefined, '', 'false', 'off', '1', 'TRUE', 'True', ' true', 'true '])('writes nothing for %s', (flag) => {
    expect(run(flag)).toBe('')
  })

  it('recovery between history read and publication cannot acquire the apply/rollback lock', () => {
    expect(run('true', true)).toContain('state=success')
  })

  it.each([
    { servedSha: 'b'.repeat(40) },
    { servedDigest: 'sha256:' + 'e'.repeat(64) },
    { health: 'unhealthy' },
    { evidence: { digest: null } },
  ])('fresh readback fails closed before GitHub writes: %j', (options) => {
    expect(run('true', false, { ...options, status: 1 })).toBe('')
  })

  it.each(['rollback_failed', 'failed', 'superseded'])('no publication for %s', (outcome) => {
    expect(run('true', false, { evidence: { outcome } })).toBe('')
  })

  it('records a successful rollback only while its predecessor is served', () => {
    const predecessor = 'b'.repeat(40)
    const predecessorDigest = 'sha256:' + 'e'.repeat(64)
    expect(
      run('true', false, {
        servedSha: predecessor,
        servedDigest: predecessorDigest,
        evidence: { outcome: 'rolled_back', predecessor_sha: predecessor, predecessor_digest: predecessorDigest },
      }),
    ).toContain(`"ref":"${predecessor}"`)
  })

  it('holds the deploy lock during both GitHub writes', () => {
    expect(run('true', false, { raceOnWrite: true })).toContain('state=success')
  })

  it('kills hung publication and releases the lock before rollback wait expires', () => {
    expect(run('true', false, { hang: true, status: 124 })).toBe('')
  })

  it('refuses missing gh before attempting readback', () => {
    expect(run('true', false, { noGh: true, status: 1, stderr: 'gh is required for live publication' })).toBe('')
  })

  it('explicit true records fresh SHA and success', () => {
    const posted = run('true')
    expect(posted).toContain(`"ref":"${sha}"`)
    expect(posted).toContain('"environment":"live"')
    expect(posted).toContain('state=success')
  })
})
