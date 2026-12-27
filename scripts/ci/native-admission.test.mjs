import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { admitNative, nativeCoverage, nativeWorkflows, githubApi } from './native-admission.mjs'

const H = 'a'.repeat(40)
const B = 'b'.repeat(40)
function fixture() {
  const pr = {
    state: 'open',
    draft: true,
    labels: [],
    head: { sha: H, repo: { full_name: 'owner/repo' } },
    base: { sha: B },
    changed_files: 1,
  }
  const run = {
    id: 9,
    path: '.github/workflows/ios.yml',
    event: 'pull_request',
    head_sha: H,
    head_repository: { full_name: 'owner/repo' },
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    created_at: '2026-12-27T01:00:00Z',
  }
  const jobs = [
    {
      name: 'build',
      conclusion: 'success',
      run_attempt: 1,
      steps: [{ name: `Native proof ${B} ${H}`, conclusion: 'success' }],
    },
  ]
  const api = {
    pr: async () => JSON.parse(JSON.stringify(pr)),
    files: async () => [{ filename: 'ios/App.swift' }],
    runs: async () => ({ workflow_runs: [run] }),
    jobs: async () => ({ jobs }),
  }
  return { pr, run, jobs, api }
}
const admit = (f, options = {}) => admitNative({ api: f.api, head: H, base: B, ...options })

await test('native draft without final-validation request cannot pass', async () => {
  await assert.rejects(admit(fixture()), /draft/)
})
await test('native draft with explicit validation and exact head proof passes', async () => {
  const f = fixture()
  f.pr.labels = [{ name: 'native-validation' }]
  assert.equal((await admit(f)).length, 1)
})
await test('a ready PR also requires exact native proof', async () => {
  const f = fixture()
  f.pr.draft = false
  assert.equal((await admit(f)).length, 1)
})
for (const [name, mutate] of [
  [
    'missing checkout proof',
    (f) => {
      delete f.jobs[0].steps
    },
  ],
  [
    'checkout proof for an old base',
    (f) => {
      f.jobs[0].steps[0].name = 'Native proof ' + 'c'.repeat(40) + ' ' + H
    },
  ],
  [
    'old head',
    (f) => {
      f.run.head_sha = 'c'.repeat(40)
    },
  ],
  [
    'manual run',
    (f) => {
      f.run.event = 'workflow_dispatch'
    },
  ],
  [
    'wrong workflow',
    (f) => {
      f.run.path = '.github/workflows/android.yml'
    },
  ],
  [
    'wrong repository',
    (f) => {
      f.run.head_repository.full_name = 'other/repo'
    },
  ],
  [
    'failed workflow',
    (f) => {
      f.run.conclusion = 'failure'
    },
  ],
  [
    'cancelled workflow',
    (f) => {
      f.run.conclusion = 'cancelled'
    },
  ],
  [
    'skipped native job',
    (f) => {
      f.jobs[0].conclusion = 'skipped'
    },
  ],
  [
    'failed native job',
    (f) => {
      f.jobs[0].conclusion = 'failure'
    },
  ],
  [
    'missing native job',
    (f) => {
      f.jobs.length = 0
    },
  ],
  [
    'partial rerun',
    (f) => {
      f.run.run_attempt = 2
    },
  ],
  [
    'duplicate job',
    (f) => {
      f.jobs.push({ ...f.jobs[0] })
    },
  ],
  [
    'missing run fields',
    (f) => {
      delete f.run.run_attempt
    },
  ],
  [
    'missing file count',
    (f) => {
      delete f.pr.changed_files
    },
  ],
  [
    'unknown draft state',
    (f) => {
      delete f.pr.draft
    },
  ],
  [
    'closed PR',
    (f) => {
      f.pr.state = 'closed'
    },
  ],
  [
    'stale base',
    (f) => {
      f.pr.base.sha = 'c'.repeat(40)
    },
  ],
  [
    'head changed before admission',
    (f) => {
      f.pr.head.sha = 'c'.repeat(40)
    },
  ],
  [
    'truncated file list',
    (f) => {
      f.pr.changed_files = 2
    },
  ],
  [
    'unreadable file list',
    (f) => {
      f.api.files = async () => null
    },
  ],
  [
    'API refused',
    (f) => {
      f.api.runs = async () => {
        throw new Error('HTTP 403')
      }
    },
  ],
])
  await test('refuses ' + name, async () => {
    const f = fixture()
    f.pr.draft = false
    mutate(f)
    await assert.rejects(admit(f, { timeout: 0 }), /./)
  })
await test('newer failed run cannot reuse an older success on the same head', async () => {
  const f = fixture()
  f.pr.draft = false
  f.api.runs = async () => ({
    workflow_runs: [f.run, { ...f.run, id: 10, created_at: '2026-12-27T02:00:00Z', conclusion: 'failure' }],
  })
  await assert.rejects(admit(f), /failure/)
})
await test('web-only changes need no native runs, including drafts', async () => {
  const f = fixture()
  f.api.files = async () => [{ filename: 'src/App.tsx' }]
  f.api.runs = async () => {
    throw new Error('should not query native')
  }
  assert.deepEqual(await admit(f), [])
})
await test('head or base changed while reading evidence refuses the result', async () => {
  for (const side of ['head', 'base']) {
    const f = fixture()
    f.pr.draft = false
    f.api.jobs = async () => {
      f.pr[side].sha = 'c'.repeat(40)
      return { jobs: f.jobs }
    }
    await assert.rejects(admit(f), /identity/)
  }
})
await test('pending evidence waits inside the bounded admission, then passes', async () => {
  const f = fixture()
  f.pr.draft = false
  let calls = 0
  f.api.runs = async () => ({ workflow_runs: ++calls === 1 ? [] : [f.run] })
  assert.equal((await admit(f, { timeout: 1000, pause: async () => {} })).length, 1)
  assert.equal(calls, 2)
})
await test('missing or unfinished evidence times out closed', async () => {
  for (const missing of [true, false]) {
    const f = fixture()
    f.pr.draft = false
    if (missing) f.api.runs = async () => ({ workflow_runs: [] })
    else f.run.status = 'in_progress'
    await assert.rejects(admit(f, { timeout: 0 }), /timeout/)
  }
})

await test('renaming native files away still requires their native workflow', async () => {
  const f = fixture()
  f.pr.draft = false
  f.api.files = async () => [{ filename: 'archive/App.swift', previous_filename: 'ios/App.swift' }]
  assert.equal((await admit(f)).length, 1)
})
await test('file pagination cannot hide a native path beyond page one', async () => {
  const f = fixture()
  f.pr.draft = false
  f.pr.changed_files = 101
  f.api.files = async (page) =>
    page === 1 ? Array.from({ length: 100 }, (_, i) => ({ filename: `src/${i}.tsx` })) : [{ filename: 'ios/App.swift' }]
  assert.equal((await admit(f)).length, 1)
})
await test('GitHub file limit is refused before any potentially truncated list', async () => {
  const f = fixture()
  f.pr.draft = false
  f.pr.changed_files = 3000
  await assert.rejects(admit(f), /truncated/)
})

await test('native workflow filters, draft conditions and required gate stay wired together', () => {
  for (const [name, rule] of Object.entries(nativeCoverage)) {
    const text = readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8')
    const block = text.match(/ {2}pull_request:([\s\S]*?)(?=\n(?:[^ \n]| {2}[a-z_]+:)|$)/)[1]
    const paths = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort((a, b) => a.localeCompare(b))
    assert.deepEqual(
      paths,
      [...rule.prefixes.map((p) => p + '**'), `.github/workflows/${name}.yml`].sort((a, b) => a.localeCompare(b)),
    )
    for (const event of ['opened', 'synchronize', 'reopened', 'ready_for_review', 'labeled'])
      assert.ok(block.includes(event))
    const jobs = [...text.matchAll(/^ {2}([a-z-]+):$/gm)]
      .map((m) => m[1])
      .filter((n) => !['push', 'workflow_dispatch', 'pull_request', 'release', 'announce'].includes(n))
    assert.deepEqual(
      jobs.sort((a, b) => a.localeCompare(b)),
      [...rule.jobs].sort((a, b) => a.localeCompare(b)),
    )
    for (const job of rule.jobs) {
      const jobBlock = text.split(`  ${job}:`)[1].split(/\n {2}[a-z-]+:/)[0]
      assert.match(jobBlock, /if:.*github.event.pull_request.draft.*native-validation/)
      assert.match(jobBlock, /name: Native proof.*pull_request.base.sha.*pull_request.head.sha/)
      assert.match(jobBlock, /uses: .\/.github\/actions\/native-proof/)
    }
  }
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')
  const gate = ci.split('  tests:')[1]
  assert.match(gate, /needs: test/)
  assert.match(gate, /if: always\(\)/)
  assert.match(gate, /run: test.*needs.test.result.*success/)
  assert.match(gate, /if: github.event_name == 'pull_request'/)
  assert.match(gate, /run: node scripts\/ci\/native-admission.mjs/)
  assert.match(ci, /run: node --test scripts\/ci\/native-admission.test.mjs/)
})
await test('shared BlitzKit changes require both mobile workflows, not release pipelines', () => {
  assert.deepEqual(nativeWorkflows(['ios/BlitzKit/rust/src/lib.rs']), ['ios', 'android'])
})
await test('API permission failures reject rather than supplying empty successful evidence', async () => {
  const api = githubApi({
    repository: 'owner/repo',
    number: 1,
    token: 'fixture',
    request: async () => ({ ok: false, status: 403 }),
  })
  await assert.rejects(api.runs('ios', H), /HTTP 403/)
})

await test('the real composite action accepts only the exact merge parents', () => {
  const source = readFileSync(new URL('../../.github/actions/native-proof/action.yml', import.meta.url), 'utf8')
  const script = source
    .split('      run: |\n')[1]
    .split('\n')
    .map((line) => line.slice(8))
    .join('\n')
  const cwd = mkdtempSync(join(tmpdir(), 'native-proof-'))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  try {
    git('init', '-q')
    const tree = execFileSync('git', ['mktree'], { cwd, input: '', encoding: 'utf8' }).trim()
    const commit = (parents, message) => {
      const object =
        `tree ${tree}\n` +
        parents.map((parent) => `parent ${parent}\n`).join('') +
        `author Fixture <fixture@example.invalid> 1 +0000\ncommitter Fixture <fixture@example.invalid> 1 +0000\n\n${message}\n`
      return execFileSync('git', ['hash-object', '-w', '-t', 'commit', '--stdin'], {
        cwd,
        input: object,
        encoding: 'utf8',
      }).trim()
    }
    const base = commit([], 'base')
    const head = commit([base], 'head')
    const merge = commit([base, head], 'merge')
    git('update-ref', 'HEAD', merge)
    const run = (b, h) =>
      execFileSync('bash', ['-c', script], { cwd, env: { ...process.env, BASE_SHA: b, HEAD_SHA: h }, stdio: 'pipe' })
    assert.doesNotThrow(() => run(base, head))
    assert.throws(() => run('c'.repeat(40), head))
    assert.throws(() => run(base, 'c'.repeat(40)))
    git('update-ref', 'HEAD', head)
    assert.throws(() => run(base, head))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
