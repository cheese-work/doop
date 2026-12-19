#!/usr/bin/env node
import { verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
const [L, BOT] = [new Set(['anthropic', 'google', 'openai', 'human']), /\[bot\]$|^re-cheese-dev$|^github-actions$/i]
const SOURCES = new Set(['multica-signed-attestation', 'github-verified-identity'])
const norm = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '')
const ok = (x) => x?.trusted === true && norm(x.actor) && !BOT.test(norm(x.actor)) && L.has(x.lab)
const id = (x) => [norm(x.actor), x.lab, x.trusted]
export const msg = (p) => [p.source, p.repo, `${p.pr}`, p.sha, p.verdict, p.authors.map(id), id(p.reviewer)]
export function verifyXlab(p, { repo, pr, sha, key }) {
  if (!p || typeof p !== 'object' || Array.isArray(p) || !key) return 'FAIL: missing proof or key'
  if (!repo || !/^[1-9]\d*$/.test(`${pr ?? ''}`) || !/^[0-9a-f]{40}$/.test(`${sha ?? ''}`)) return 'FAIL: bad target'
  if (!SOURCES.has(p.source) || p.verdict !== 'PASS' || typeof p.signature !== 'string') return 'FAIL: untrusted proof'
  if (p.repo !== repo || typeof p.pr === 'object' || `${p.pr}` !== `${pr}` || p.sha !== sha) return 'FAIL: stale/bind'
  if (!Array.isArray(p.authors) || !p.authors.length || !p.authors.every(ok) || !ok(p.reviewer)) return 'FAIL: actor'
  if (p.authors.some((a) => a.lab === p.reviewer.lab || norm(a.actor) === norm(p.reviewer.actor))) return 'FAIL: same'
  if (!verify(null, Buffer.from(JSON.stringify(msg(p))), key, Buffer.from(p.signature, 'base64'))) return 'FAIL: sig'
  return `PASS: ${p.reviewer.lab} verified ${repo}#${pr}@${sha.slice(0, 12)}`
}
if (/xlab-verify\.mjs$/.test(process.argv[1] ?? '')) {
  const [f, repo, pr, sha, k] = process.argv.slice(2)
  let out = 'FAIL: missing proof or key'
  try {
    if (f && k) out = verifyXlab(JSON.parse(readFileSync(f, 'utf8')), { repo, pr, sha, key: readFileSync(k, 'utf8') })
  } catch {
    out = 'FAIL: invalid proof or key'
  }
  console.log(out)
  process.exitCode = out.startsWith('PASS:') ? 0 : 1
}
