#!/usr/bin/env node
import { readFileSync } from 'node:fs'
const LABS = new Set(['anthropic', 'google', 'openai', 'human'])
const SOURCES = new Set(['multica-signed-attestation', 'github-verified-identity'])
const BOT = /\[bot\]$|^re-cheese-dev$|^github-actions$/i
const norm = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '')
const ok = (x) => x?.trusted === true && norm(x.actor) && !BOT.test(norm(x.actor)) && LABS.has(x.lab)
export function verifyXlab(p, { repo, pr, sha }) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'FAIL: invalid proof'
  if (!repo || !/^[1-9]\d*$/.test(`${pr ?? ''}`) || !/^[0-9a-f]{40}$/.test(`${sha ?? ''}`)) return 'FAIL: bad target'
  if (!SOURCES.has(p.source) || p.signed !== true || !norm(p.signature)) return 'FAIL: unsigned/untrusted proof'
  if (p.repo !== repo || typeof p.pr === 'object' || `${p.pr}` !== `${pr}` || p.sha !== sha) return 'FAIL: stale/bind'
  if (p.verdict !== 'PASS') return 'FAIL: verdict not PASS'
  if (!Array.isArray(p.authors) || !p.authors.length || !p.authors.every(ok)) return 'FAIL: untrusted author'
  if (!ok(p.reviewer)) return 'FAIL: untrusted or bot reviewer'
  const rId = norm(p.reviewer.actor)
  if (p.authors.some((a) => a.lab === p.reviewer.lab || norm(a.actor) === rId)) return 'FAIL: same lab or actor'
  return `PASS: ${p.reviewer.lab} verified ${repo}#${pr}@${sha.slice(0, 12)}`
}
if (/xlab-verify\.mjs$/.test(process.argv[1] ?? '')) {
  const [f, repo, pr, sha] = process.argv.slice(2)
  let msg = 'FAIL: missing proof file'
  try {
    if (f) msg = verifyXlab(JSON.parse(readFileSync(f, 'utf8')), { repo, pr, sha })
  } catch {
    msg = 'FAIL: unreadable proof'
  }
  console.log(msg)
  process.exitCode = msg.startsWith('PASS:') ? 0 : 1
}
