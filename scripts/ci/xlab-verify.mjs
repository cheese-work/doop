#!/usr/bin/env node
import { readFileSync } from 'node:fs'
const LABS = new Set(['anthropic', 'google', 'openai', 'human'])
const SOURCES = new Set(['multica-attestation', 'github-verified-identity'])
const BOT = /\[bot\]$|^re-cheese-dev$|^github-actions$/i
const ok = (x) =>
  x?.trusted === true && typeof x.actor === 'string' && x.actor.trim() && !BOT.test(x.actor.trim()) && LABS.has(x.lab)
export function verifyXlab(p, { repo, pr, sha }) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'FAIL: invalid proof'
  if (!repo || !/^[1-9]\d*$/.test(`${pr ?? ''}`) || !/^[0-9a-f]{40}$/.test(`${sha ?? ''}`)) return 'FAIL: bad target'
  if (!SOURCES.has(p.source)) return 'FAIL: untrusted source'
  if (p.repo !== repo || typeof p.pr === 'object' || `${p.pr}` !== `${pr}` || p.sha !== sha) return 'FAIL: stale/bind'
  if (p.verdict !== 'PASS') return 'FAIL: verdict not PASS'
  if (!Array.isArray(p.authors) || !p.authors.length || !p.authors.every(ok)) return 'FAIL: untrusted author'
  if (!ok(p.reviewer)) return 'FAIL: untrusted or bot reviewer'
  if (p.authors.some((a) => a.lab === p.reviewer.lab)) return 'FAIL: same-lab review'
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
