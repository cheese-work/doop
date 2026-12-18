#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const XLAB = join(ROOT, 'scripts', 'ci', 'xlab-verify.mjs')
const LOC = join(ROOT, 'scripts', 'ci', 'loc-budget.mjs')
const ACTION = join(ROOT, '.github', 'actions', 'sdtd-gate', 'action.yml')
const [REPO, PR, SHA_A, SHA_B] = ['cheese-work/doop', '264', 'a'.repeat(40), 'b'.repeat(40)]

const KEYS = generateKeyPairSync('ed25519')
const OTHER_KEYS = generateKeyPairSync('ed25519')
const PUB_PEM = KEYS.publicKey.export({ type: 'spki', format: 'pem' }).toString()

const runNode = (script, args, cwd = ROOT) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' })
const withTemp = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'sdtd-gate-'))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const norm = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '')
const signProof = (p, privKey = KEYS.privateKey) => {
  const payload = JSON.stringify([
    p.source,
    p.repo,
    `${p.pr}`,
    p.sha,
    p.verdict,
    (p.authors ?? []).map((a) => [norm(a.actor), a.lab]),
    [norm(p.reviewer?.actor), p.reviewer?.lab],
  ])
  return { ...p, signature: sign(null, Buffer.from(payload), privKey).toString('base64') }
}
const proof = (over = {}, privKey = KEYS.privateKey) => {
  const base = {
    source: 'multica-signed-attestation',
    repo: REPO,
    pr: 264,
    sha: SHA_A,
    verdict: 'PASS',
    authors: [{ actor: 'devpool-neon-high', lab: 'google', trusted: true }],
    reviewer: { actor: 'producto', lab: 'openai', trusted: true },
    ...over,
  }
  return 'signature' in over ? base : signProof(base, privKey)
}
const runXlab = (p, target = [REPO, PR, SHA_A], pubPem = PUB_PEM) =>
  withTemp((d) => {
    const f = join(d, 'p.json')
    const k = join(d, 'pub.pem')
    writeFileSync(f, typeof p === 'string' ? p : JSON.stringify(p))
    if (pubPem !== null) writeFileSync(k, pubPem)
    return runNode(XLAB, pubPem === null ? [f, ...target] : [f, ...target, k])
  })
const initRepo = (dir) => {
  const git = (...a) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' })
  const write = (rel, n) => {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, typeof n === 'number' ? Array.from({ length: n }, (_, i) => `l${i}`).join('\n') + '\n' : n)
  }
  git('init', '-q', '-b', 'base')
  write('README.md', 'init\n')
  git('add', '-A')
  git('commit', '-qm', 'init')
  return { git, write }
}
const extractActionScript = () => {
  const yml = readFileSync(ACTION, 'utf8')
  const marker = '      run: |\n'
  const idx = yml.indexOf(marker)
  assert.notEqual(idx, -1, 'action.yml must contain bash run block')
  return yml
    .slice(idx + marker.length)
    .split('\n')
    .map((l) => (l.startsWith('        ') ? l.slice(8) : l))
    .join('\n')
}

export const sdtdGateCases = [
  {
    name: 'xlab-verify is <= 30 lines and passes valid Ed25519-signed cross-lab PASS',
    run() {
      assert.ok(readFileSync(XLAB, 'utf8').trimEnd().split('\n').length <= 30)
      const ok = runXlab(proof())
      assert.equal(ok.status, 0, ok.stdout + ok.stderr)
      assert.match(ok.stdout, /^PASS:/)
      const multi = runXlab(
        proof({
          authors: [
            { actor: 'devpool-neon-high', lab: 'google', trusted: true },
            { actor: 'devpool', lab: 'anthropic', trusted: true },
          ],
        }),
      )
      assert.equal(multi.status, 0, multi.stdout + multi.stderr)
    },
  },
  {
    name: 'xlab-verify rejects invalid/tampered/wrong-key signatures, same-actor, same-lab, stale SHA, and bots',
    run() {
      const signed = proof()
      const tampered = { ...signed, reviewer: { actor: 'other', lab: 'openai', trusted: true } }
      const bad = [
        runXlab(proof({ signature: 'invalid' })),
        runXlab(proof({ signature: '' })),
        runXlab(proof({}, OTHER_KEYS.privateKey)),
        runXlab(tampered),
        runXlab(signed, [REPO, PR, SHA_A], null),
        runXlab(signed, [REPO, PR, SHA_A], 'not-a-pem-key'),
        runXlab(
          proof({
            authors: [{ actor: 'Example', lab: 'google', trusted: true }],
            reviewer: { actor: ' example ', lab: 'openai', trusted: true },
          }),
        ),
        runXlab(proof({ reviewer: { actor: 'reviewman', lab: 'google', trusted: true } })),
        runXlab(
          proof({
            authors: [
              { actor: 'devpool-neon-high', lab: 'google', trusted: true },
              { actor: 'devpool', lab: 'anthropic', trusted: true },
            ],
            reviewer: { actor: 'captain-lead', lab: 'anthropic', trusted: true },
          }),
        ),
        runXlab(proof({ source: 'multica-attestation' })),
        runXlab(proof({ source: 'pr-body' })),
        runXlab(proof({ sha: SHA_B })),
        runXlab(proof({ repo: 'cheese-work/erus' })),
        runXlab(proof({ pr: 999 })),
        runXlab(proof({ verdict: 'CHANGES' })),
        runXlab(proof({ reviewer: { actor: 're-cheese-dev[bot]', lab: 'openai', trusted: true } })),
        runXlab(proof({ authors: [{ actor: 're-cheese-dev[bot]', lab: 'google', trusted: true }] })),
        runXlab(proof({ reviewer: { actor: 'producto', lab: 'openai', trusted: false } })),
        runXlab(proof({ authors: [] })),
        runXlab('{bad'),
        runNode(XLAB, []),
        runNode(XLAB, ['/nonexistent/p.json', REPO, PR, SHA_A, '/nonexistent/k.pem']),
        runXlab(proof(), [REPO, PR, 'bad-sha']),
      ]
      for (const r of bad) {
        assert.equal(r.status, 1)
        assert.match(r.stdout, /^FAIL:/)
      }
    },
  },
  {
    name: 'loc-budget enforces 300/301, merge-base, clean renames, rename abuse, and android build path',
    run() {
      withTemp((dir) => {
        const { git, write } = initRepo(dir)
        write('src/a.ts', 120)
        write('src/movable.ts', 350)
        write('tests/smuggle.test.ts', 350)
        git('add', '-A')
        git('commit', '-qm', 'seed')
        git('switch', '-q', '-c', 'pr')
        git('switch', '-q', 'base')
        write('src/baseOnly.ts', 400)
        git('add', '-A')
        git('commit', '-qm', 'advance base')
        git('switch', '-q', 'pr')
        write('src/a.ts', '')
        write('src/b.ts', 178)
        git('mv', 'src/movable.ts', 'src/renamed.ts')
        const renamed = readFileSync(join(dir, 'src/renamed.ts'), 'utf8').replace('l0', 'x0')
        writeFileSync(join(dir, 'src/renamed.ts'), renamed)
        write('tests/b.test.ts', 500)
        write('bun.lock', 900)
        write('dist/bundle.js', 400)
        write('android/app/build/generated/R.java', 400)
        git('add', '-A')
        git('commit', '-qm', 'exact 300')
        const p300 = runNode(LOC, ['--base', 'base', '--head', 'HEAD', '--json'], dir)
        assert.equal(p300.status, 0, p300.stdout + p300.stderr)
        assert.equal(JSON.parse(p300.stdout).prodLoc, 300)

        write('src/b.ts', 179)
        git('add', '-A')
        git('commit', '-qm', '301')
        assert.equal(runNode(LOC, ['--base', 'base', '--head', 'HEAD']).status, 1)

        git('reset', '--hard', 'HEAD~1')
        write('android/app/src/main/java/design/doop/android/build/Release.kt', 301)
        git('add', '-A')
        git('commit', '-qm', 'android build package')
        const androidPkg = runNode(LOC, ['--base', 'base', '--head', 'HEAD', '--json'], dir)
        assert.equal(androidPkg.status, 1)
        assert.ok(JSON.parse(androidPkg.stdout).prodLoc >= 601)

        git('reset', '--hard', 'HEAD~1')
        git('mv', 'tests/smuggle.test.ts', 'src/smuggle.ts')
        git('add', '-A')
        git('commit', '-qm', 'smuggle test to prod')
        assert.equal(runNode(LOC, ['--base', 'base', '--head', 'HEAD']).status, 1)

        git('reset', '--hard', 'HEAD~1')
        git('mv', 'src/renamed.ts', 'tests/hidden.test.ts')
        git('add', '-A')
        git('commit', '-qm', 'hide prod in tests')
        assert.equal(runNode(LOC, ['--base', 'base', '--head', 'HEAD']).status, 1)
      })
    },
  },
  {
    name: 'loc-budget blocks exclusion abuse paths, avoids truncation, and fails closed on invalid input',
    run() {
      withTemp((dir) => {
        const f = join(dir, 'in.numstat')
        const abuse = [
          'src/a.test.ts',
          'server/a.spec.ts',
          'src/tests/a.ts',
          'src/a.generated.ts',
          'server/generated/a.ts',
          'src/bun.lock',
          'android/app/src/main/java/design/doop/android/build/Release.kt',
          'android/app/src/main/java/design/doop/android/src/test/Spoof.kt',
          'ios/Doop/MyTests/Spoof.swift',
          'server/db/migrations/0099_x.sql',
        ]
        for (const p of abuse) {
          writeFileSync(f, `301\t0\t${p}\0`)
          const res = runNode(LOC, ['--numstat-z-file', f, '--json'], dir)
          assert.equal(res.status, 1, p)
          assert.equal(JSON.parse(res.stdout).prodLoc, 301)
        }
        const many = Array.from({ length: 3500 }, (_, i) => `0\t0\ttests/f${i}.test.ts\0`).join('')
        writeFileSync(f, `${many}301\t0\tsrc/tail.ts\0`)
        assert.equal(runNode(LOC, ['--numstat-z-file', f]).status, 1)

        for (const bad of ['10\t0\ttests/../src/a.ts\0', 'abc\t0\tsrc/a.ts\0', '1\t1\t\0src/old.ts\0']) {
          writeFileSync(f, bad)
          assert.equal(runNode(LOC, ['--numstat-z-file', f]).status, 1)
        }
        const badArgs = [[], ['--base', '--all'], ['--base', 'missing-ref'], ['--numstat-z-file', f, '--max-loc', '0']]
        for (const args of badArgs) assert.equal(runNode(LOC, args).status, 1)
      })
    },
  },
  {
    name: 'action.yml uses trusted base checkers, rejects invalid sigs and workspace proof/key, cleans temp dir',
    run() {
      assert.equal(existsSync(ACTION), true)
      const yml = readFileSync(ACTION, 'utf8')
      assert.match(yml, /using:\s*composite/)
      assert.doesNotMatch(yml, /cp\s+"scripts\/ci\/\$name"|schedule:|upload-artifact|sleep\s+\d+/)
      const script = extractActionScript()

      withTemp((dir) => {
        const repoDir = join(dir, 'repo')
        const rtmp = join(dir, 'rtmp')
        mkdirSync(repoDir, { recursive: true })
        mkdirSync(rtmp, { recursive: true })
        const { git, write } = initRepo(repoDir)
        const emptyBase = git('rev-parse', 'HEAD').trim()
        write('scripts/ci/loc-budget.mjs', 'process.exit(0)\n')
        write('scripts/ci/xlab-verify.mjs', 'process.exit(0)\n')
        git('add', '-A')
        git('commit', '-qm', 'untrusted pr scripts')
        const spoofHead = git('rev-parse', 'HEAD').trim()
        const runAction = (env) =>
          spawnSync('bash', ['-c', script], { cwd: repoDir, encoding: 'utf8', env: { ...process.env, ...env } })

        const missingBase = runAction({
          RUNNER_TEMP: rtmp,
          GITHUB_WORKSPACE: repoDir,
          BASE_SHA: emptyBase,
          HEAD_SHA: spoofHead,
          REPO,
          PR_NUMBER: PR,
          MAX_LOC: '300',
          PROOF_FILE: '',
          PUBKEY_FILE: '',
        })
        assert.equal(missingBase.status, 1, 'must fail closed when base lacks checkers')
        assert.equal(readdirSync(rtmp).length, 0)

        write('scripts/ci/loc-budget.mjs', readFileSync(LOC, 'utf8'))
        write('scripts/ci/xlab-verify.mjs', readFileSync(XLAB, 'utf8'))
        git('add', '-A')
        git('commit', '-qm', 'trusted base')
        const trustedBase = git('rev-parse', 'HEAD').trim()
        write('src/ok.ts', 5)
        git('add', '-A')
        git('commit', '-qm', 'pr change')
        const prHead = git('rev-parse', 'HEAD').trim()

        const extProof = join(dir, 'ext-proof.json')
        const extBadSig = join(dir, 'ext-badsig.json')
        const extKey = join(dir, 'ext-pub.pem')
        const wsProof = join(repoDir, 'ws-proof.json')
        const wsKey = join(repoDir, 'ws-pub.pem')
        writeFileSync(extProof, JSON.stringify(proof({ sha: prHead })))
        writeFileSync(extBadSig, JSON.stringify(proof({ sha: prHead, signature: 'invalid' })))
        writeFileSync(extKey, PUB_PEM)
        writeFileSync(wsProof, JSON.stringify(proof({ sha: prHead })))
        writeFileSync(wsKey, PUB_PEM)

        const baseEnv = {
          RUNNER_TEMP: rtmp,
          GITHUB_WORKSPACE: repoDir,
          BASE_SHA: trustedBase,
          HEAD_SHA: prHead,
          REPO,
          PR_NUMBER: PR,
          MAX_LOC: '300',
        }
        assert.equal(runAction({ ...baseEnv, PROOF_FILE: extBadSig, PUBKEY_FILE: extKey }).status, 1)
        assert.equal(runAction({ ...baseEnv, PROOF_FILE: extProof, PUBKEY_FILE: '' }).status, 1)
        assert.equal(runAction({ ...baseEnv, PROOF_FILE: wsProof, PUBKEY_FILE: extKey }).status, 1)
        assert.equal(runAction({ ...baseEnv, PROOF_FILE: extProof, PUBKEY_FILE: wsKey }).status, 1)

        const pass = runAction({ ...baseEnv, PROOF_FILE: extProof, PUBKEY_FILE: extKey })
        assert.equal(pass.status, 0, pass.stdout + pass.stderr)
        assert.equal(readdirSync(rtmp).length, 0)
      })
    },
  },
]

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = 0
  for (const tc of sdtdGateCases) {
    try {
      tc.run()
      console.log(`PASS: ${tc.name}`)
    } catch (err) {
      failed++
      console.error(`FAIL: ${tc.name}\n  ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  console.log(`\n${sdtdGateCases.length - failed}/${sdtdGateCases.length} passed`)
  process.exitCode = failed === 0 ? 0 : 1
}
