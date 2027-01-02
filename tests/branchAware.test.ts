import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assertBranch,
  mergerOf,
  recheckOp,
  // @ts-expect-error plain .mjs script, no type declarations
} from '../scripts/deploy-gate.mjs'
// @ts-expect-error plain .mjs script, no type declarations
import { d1RunsPath, dispatchArgs } from '../scripts/cd-watch.mjs'
// @ts-expect-error plain .mjs script, no type declarations
import { assertBranch as changelogAssertBranch } from '../scripts/changelog-line.mjs'

/* CHE-11272 (plan CHE-11243 r2, Step 2). The deploy line moves from `cheese/main` to `main`. Every consumer takes the
   branch as an explicit, validated input: the old default works before the flip and `main` works after, with no
   fallback in between. A missing or invalid branch fails before any read or write. */
const REPO = 'cheese-work/doop'
const RUNNING = 'a'.repeat(40)
const CAND = 'c'.repeat(40)
const D_PRED = 'sha256:' + 'd'.repeat(64)
const D_CAND = 'sha256:' + 'e'.repeat(64)
const CLEAR = 'clear:' + '0'.repeat(32) + ':restore'
const BOT = 'github-actions[bot]'

/* GitHub reads of mergerOf: the PR that merged `sha`, with `base` as its base branch. */
const prApi = (base: string, login: string | null = 'congvc-dev') => {
  const reads: string[] = []
  const ghApi = async (path: string) => {
    reads.push(path)
    if (path === `repos/${REPO}/commits/${CAND}/pulls`) return [{ number: 7, merge_commit_sha: CAND }]
    if (path === `repos/${REPO}/pulls/7`) {
      return {
        number: 7,
        merged_at: '2026-12-08T00:00:00Z',
        merge_commit_sha: CAND,
        base: { ref: base },
        merged_by: login ? { login } : null,
      }
    }
    throw new Error(`unexpected read ${path}`)
  }
  return { ghApi, reads }
}

describe('assertBranch', () => {
  it.each(['cheese/main', 'main', 'release/2026-12', 'feature_x.y'])('accepts %s', (b) => {
    expect(assertBranch(b)).toBe(b)
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['empty', ''],
    ['blank', '   '],
    ['a full ref', 'refs/heads/main'],
    ['a leading dash (an option)', '--main'],
    ['a space', 'ma in'],
    ['a newline', 'main\nGITHUB_OUTPUT=x'],
    ['a double dot', 'a..b'],
    ['a trailing slash', 'main/'],
    ['a leading slash', '/main'],
    ['a .lock suffix', 'main.lock'],
    ['a query separator', 'main&event=pull_request'],
    ['a number', 7],
  ])('refuses %s', (_n, b) => {
    expect(() => assertBranch(b)).toThrow(/branch/i)
  })
})

describe('the two assertBranch copies agree', () => {
  // changelog-line.mjs is copied from the base SHA in CI, so it cannot import deploy-gate.mjs; this keeps the copies equal.
  const corpus: unknown[] = [
    'cheese/main',
    'main',
    'release/2026-12',
    'feature_x.y',
    undefined,
    null,
    '',
    '   ',
    'refs/heads/main',
    '--main',
    'ma in',
    'main\nx',
    'a..b',
    'a//b',
    'main/',
    '/main',
    'main.lock',
    'main&event=pull_request',
    7,
    {},
  ]
  it.each(corpus.map((b) => [JSON.stringify(b) ?? 'undefined', b]))('%s', (_n, b) => {
    const verdict = (f: (v: unknown) => unknown) => {
      try {
        return { ok: f(b) }
      } catch {
        return { ok: false as const }
      }
    }
    expect(verdict(changelogAssertBranch)).toEqual(verdict(assertBranch))
  })
})

describe('mergerOf names the merger only for a merge into the trusted branch', () => {
  it('a PR into cheese/main authorizes under cheese/main', async () => {
    const { ghApi } = prApi('cheese/main')
    expect(await mergerOf({ repo: REPO, sha: CAND, ghApi, branch: 'cheese/main' })).toEqual({ login: 'congvc-dev' })
  })

  it('a PR into main authorizes under main', async () => {
    const { ghApi } = prApi('main')
    expect(await mergerOf({ repo: REPO, sha: CAND, ghApi, branch: 'main' })).toEqual({ login: 'congvc-dev' })
  })

  it('a main candidate cannot authorize a cheese/main PR merge', async () => {
    const { ghApi } = prApi('main')
    const r = await mergerOf({ repo: REPO, sha: CAND, ghApi, branch: 'cheese/main' })
    expect(r).toMatchObject({ error: expect.stringContaining('into cheese/main') })
    expect(r).not.toHaveProperty('login')
  })

  it('a cheese/main PR cannot authorize a main candidate', async () => {
    const { ghApi } = prApi('cheese/main')
    const r = await mergerOf({ repo: REPO, sha: CAND, ghApi, branch: 'main' })
    expect(r).toMatchObject({ error: expect.stringContaining('into main') })
    expect(r).not.toHaveProperty('login')
  })

  it.each([undefined, '', 'refs/heads/main'])('refuses branch %j before any GitHub read', async (branch) => {
    const { ghApi, reads } = prApi('cheese/main')
    await expect(mergerOf({ repo: REPO, sha: CAND, ghApi, branch })).rejects.toThrow(/branch/i)
    expect(reads).toEqual([])
  })
})

/* recheckOp at pre-arm: a deploy whose commits were merged into another branch is a skip, never a go. */
function preArm(branch: unknown, base: string, over: Record<string, unknown> = {}) {
  const { ghApi, reads } = prApi(base)
  const calls: string[] = []
  const args = {
    mode: 'train',
    op: 'pre-arm',
    repo: REPO,
    extra: '',
    candidate: { sha: CAND, digest: D_CAND },
    predecessorDigest: D_PRED,
    event: 'schedule',
    actor: BOT,
    trigger: BOT,
    attempt: '1',
    inputs: {},
    ghApi,
    varsAgeSeconds: 5,
    vars: { DOOP_DEPLOY_TRAIN: 'on', MAIN_RED_PAUSED: '' },
    markerStore: { read: async () => CLEAR },
    running: async () => (calls.push('running'), { digest: D_PRED, label: RUNNING }),
    isAncestor: async (a: string, b: string) => a === RUNNING && b === CAND,
    firstParent: async () => [CAND],
    quiescent: async () => (calls.push('quiescent'), { ok: true }),
    branch,
    ...over,
  }
  return { run: () => recheckOp(args), reads, calls }
}

describe('recheckOp pre-arm is branch-aware', () => {
  it.each(['cheese/main', 'main'])('goes when the merge was into the trusted branch %s', async (b) => {
    expect(await preArm(b, b).run()).toMatchObject({ go: true })
  })

  it('skips a main merge under cheese/main (a main candidate cannot authorize)', async () => {
    expect(await preArm('cheese/main', 'main').run()).toMatchObject({ go: false, skip: true })
  })

  it('skips a cheese/main merge under main', async () => {
    expect(await preArm('main', 'cheese/main').run()).toMatchObject({ go: false, skip: true })
  })

  it.each([undefined, '', 'refs/heads/main', 'a b'])('branch %j throws before quiescence or any read', async (b) => {
    const t = preArm(b, 'cheese/main')
    await expect(t.run()).rejects.toThrow(/branch/i)
    expect(t.calls).toEqual([])
    expect(t.reads).toEqual([])
  })

  // confirm and rollback do not re-check mergers, but c00.sh runs them with the same env: the branch is still required.
  it.each(['confirm', 'rollback'])('%s also refuses a missing branch', async (op) => {
    await expect(preArm(undefined, 'main', { op, expect: 'x' }).run()).rejects.toThrow(/branch/i)
  })
})

/* The CLI: environment in, GITHUB_OUTPUT out, refusal exit 1. A fake GitHub counts every request. */
async function gate(command: string[], env: Record<string, string>) {
  const urls: string[] = []
  const server = createServer((req, res) => {
    urls.push(req.url ?? '')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ total_count: 0, workflow_runs: [] }))
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const { port } = server.address() as { port: number }
  const dir = mkdtempSync(join(tmpdir(), 'branch-gate-'))
  const out = join(dir, 'output')
  writeFileSync(out, '')
  try {
    const r = await new Promise<{ code: number | null; text: string }>((done) => {
      const child = spawn('node', ['scripts/deploy-gate.mjs', ...command], {
        env: {
          PATH: process.env.PATH ?? '',
          GITHUB_API_URL: `http://127.0.0.1:${port}`,
          GITHUB_OUTPUT: out,
          GH_TOKEN: 'token-for-test',
          REPO,
          ...env,
        },
      })
      let text = ''
      child.stdout.on('data', (d) => (text += d))
      child.stderr.on('data', (d) => (text += d))
      child.on('close', (code) => done({ code, text }))
    })
    return { ...r, urls, output: readFileSync(out, 'utf8') }
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('deploy-gate CLI resolve reads the D1 runs of the trusted branch', () => {
  const train = { MODE: 'train' }

  it.each(['cheese/main', 'main'])('asks for push runs on %s only', async (DOOP_DEPLOY_BRANCH) => {
    const r = await gate(['resolve'], { ...train, DOOP_DEPLOY_BRANCH })
    expect(r.code).toBe(0)
    expect(r.urls).toHaveLength(1)
    expect(r.urls[0]).toContain(`branch=${DOOP_DEPLOY_BRANCH}&event=push`)
    // the skip reason names the branch it looked at
    expect(r.text).toContain(`no successful D1 push run on ${DOOP_DEPLOY_BRANCH}`)
  })

  it('recovery reads the same branch', async () => {
    const sha = 'f'.repeat(40)
    const r = await gate(['resolve'], { MODE: 'recovery', CANDIDATE_SHA: sha, DOOP_DEPLOY_BRANCH: 'main' })
    expect(r.urls[0]).toContain(`branch=main&event=push&head_sha=${sha}`)
  })

  it.each([
    ['missing', {}],
    ['empty', { DOOP_DEPLOY_BRANCH: '' }],
    ['a full ref', { DOOP_DEPLOY_BRANCH: 'refs/heads/main' }],
    ['an injected query', { DOOP_DEPLOY_BRANCH: 'main&status=failure' }],
  ])('%s: exits 1 with no GitHub read', async (_n, env) => {
    const r = await gate(['resolve'], { ...train, ...env })
    expect(r.code).not.toBe(0)
    expect(r.text).toContain('DOOP_DEPLOY_BRANCH')
    expect(r.urls).toEqual([])
    expect(r.output).toBe('')
  })
})

describe('deploy-gate CLI recheck refuses a missing branch before it touches the host', () => {
  it.each<Record<string, string>>([{}, { DOOP_DEPLOY_BRANCH: '' }, { DOOP_DEPLOY_BRANCH: 'a b' }])(
    '%j',
    async (env) => {
      const r = await gate(['recheck', 'train', '--op', 'pre-arm'], {
        EVENT: 'schedule',
        ACTOR: BOT,
        TRIGGER: BOT,
        ATTEMPT: '1',
        ...env,
      })
      expect(r.code).not.toBe(0)
      expect(r.text).toContain('DOOP_DEPLOY_BRANCH')
      expect(r.urls).toEqual([])
      expect(r.output).toBe('')
    },
  )
})

describe('cd-watch', () => {
  it.each(['cheese/main', 'main'])('lists D1 runs of %s', (b) => {
    expect(d1RunsPath(b, 'status=success&')).toBe(
      `actions/workflows/image.yml/runs?branch=${b}&event=push&status=success&per_page=50`,
    )
  })

  it.each(['cheese/main', 'main'])('dispatches cd-deploy.yml on %s as a schedule_backup train', (b) => {
    const args = dispatchArgs(REPO, b)
    expect(args).toContain(`repos/${REPO}/actions/workflows/cd-deploy.yml/dispatches`)
    expect(args).toContain(`ref=${b}`)
    expect(args).toContain('inputs[mode]=train')
    expect(args).toContain('inputs[schedule_backup]=true')
  })

  it.each([undefined, '', 'refs/heads/main', 'x&y'])('refuses branch %j', (b) => {
    expect(() => d1RunsPath(b, '')).toThrow(/branch/i)
    expect(() => dispatchArgs(REPO, b)).toThrow(/branch/i)
  })

  const watch = (command: string, env: Record<string, string>) =>
    new Promise<{ code: number | null; text: string; calls: string[] }>((done) => {
      const dir = mkdtempSync(join(tmpdir(), 'branch-watch-'))
      const log = join(dir, 'calls.log')
      const fake = join(dir, 'gh')
      writeFileSync(
        fake,
        `#!/usr/bin/env bash\necho "$*" >> "${log}"\ncase "$*" in *deployments*) echo '[]';; *) echo '{"total_count":0,"workflow_runs":[]}';; esac\n`,
      )
      chmodSync(fake, 0o755)
      const child = spawn('node', ['scripts/cd-watch.mjs', command], {
        env: { PATH: `${dir}:${process.env.PATH ?? ''}`, REPO, GH_TOKEN: 'x', ...env },
      })
      let text = ''
      child.stdout.on('data', (d) => (text += d))
      child.stderr.on('data', (d) => (text += d))
      child.on('close', (code) => {
        const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []
        rmSync(dir, { recursive: true, force: true })
        done({ code, text, calls })
      })
    })

  it.each<Record<string, string>>([{}, { DOOP_DEPLOY_BRANCH: '' }, { DOOP_DEPLOY_BRANCH: 'refs/heads/main' }])(
    'freshness with %j fails before any gh call, even with the train off',
    async (env) => {
      const r = await watch('freshness', { DOOP_DEPLOY_TRAIN: 'off', ...env })
      expect(r.code).toBe(1)
      expect(r.text).toContain('DOOP_DEPLOY_BRANCH')
      expect(r.calls).toEqual([])
    },
  )

  it('freshness reads the D1 runs of the branch it was given', async () => {
    const r = await watch('freshness', { DOOP_DEPLOY_TRAIN: 'on', DOOP_DEPLOY_BRANCH: 'main' })
    expect(r.code).toBe(0)
    const d1 = r.calls.filter((c) => c.includes('image.yml/runs'))
    expect(d1.length).toBeGreaterThan(0)
    for (const c of d1) expect(c).toContain('branch=main&event=push')
    expect(r.calls.join('\n')).not.toContain('cheese/main')
  })
})

/* Workflow callers. `yaml` is only a transitive dependency, so these assert on the text, like the other workflow
   guards. A caller passes the repository's own default branch: a value no branch, fork or PR can change. */
const read = (f: string) => readFileSync(f, 'utf8')
const code = (s: string) => s.replace(/^\s*#.*$/gm, '')
const DEFAULT_BRANCH = '${{ github.event.repository.default_branch }}'
const job = (text: string, name: string) => {
  const m = new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z0-9-]*:\\n|(?![\\s\\S]))`, 'm').exec(text)
  if (!m) throw new Error(`no job ${name}`)
  return m[0]
}

describe('cd-deploy.yml passes the trusted branch to every gate caller', () => {
  const deploy = read('.github/workflows/cd-deploy.yml')

  it.each(['resolve', 'deploy', 'readback-confirm', 'rollback'])(
    '%s sets DOOP_DEPLOY_BRANCH from the default branch',
    (n) => {
      expect(job(deploy, n)).toContain(`DOOP_DEPLOY_BRANCH: ${DEFAULT_BRANCH}`)
    },
  )

  it('both lift jobs run only from the default branch, read from the repository', () => {
    for (const n of ['lift-admit', 'lift']) {
      const body = job(deploy, n)
      expect(body).toContain("github.ref == format('refs/heads/{0}', github.event.repository.default_branch)")
      expect(body).not.toContain('refs/heads/cheese/main')
    }
  })

  it('names no branch literal outside comments', () => {
    expect(code(deploy)).not.toMatch(/cheese\/main|refs\/heads\/main/)
  })
})

describe('cd-live-revision.yml', () => {
  it('takes the repository default branch for observation lookup', () => {
    const watcher = code(read('.github/workflows/cd-live-revision.yml'))
    expect(job(watcher, 'live-revision')).toContain(`DOOP_DEPLOY_BRANCH: ${DEFAULT_BRANCH}`)
    expect(job(watcher, 'record-live')).not.toContain('DOOP_DEPLOY_BRANCH')
    expect(watcher).not.toMatch(/cheese\/main|refs\/heads\/main/)
  })
})

describe('ci.yml', () => {
  const ci = read('.github/workflows/ci.yml')

  it('hands the changelog guard the default branch, as an option the base-SHA checker may ignore', () => {
    const step = ci.slice(ci.indexOf('- name: Changelog line'), ci.indexOf('  typecheck:'))
    expect(step).toContain(`DOOP_DEPLOY_BRANCH: ${DEFAULT_BRANCH}`)
    expect(step).toMatch(
      /changelog-line\.mjs" --pr "\$work\/pr\.json" --files "\$work\/files\.txt" --branch "\$DOOP_DEPLOY_BRANCH"/,
    )
  })

  /* RC-339. image.yml already runs this exact suite (`uses: ./.github/workflows/ci.yml`) on every push to cheese/main,
     so a standalone CI push run was the same suite twice per merge. CI keeps its PR and workflow_call triggers only. */
  it("runs on PRs and as image.yml's called suite, never as a second push run", () => {
    const on = /^on:\n((?: {2}.*\n|\n)+?)(?=^\S)/m.exec(ci)?.[1] ?? ''
    expect(on).not.toMatch(/^ {2}push:/m)
    expect(on).toMatch(/^ {2}pull_request:/m)
    expect(on).toMatch(/^ {2}workflow_call:/m)
    const image = read('.github/workflows/image.yml')
    expect(image).toMatch(/^on:\n {2}push:\n {4}branches: \[cheese\/main\]/m)
    expect(image).toMatch(/^ {4}uses: \.\/\.github\/workflows\/ci\.yml$/m)
  })
})
