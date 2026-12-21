#!/usr/bin/env node
// RC-179: a PR title ends with exactly one merge strategy marker, ` [squash]` or ` [merge]`, so the merger never has
// to guess. Zero dependencies; Node 18+. Exit 0 pass, 1 rejected title, 2 unusable input (fails closed).
// Usage: node scripts/ci/pr-title-strategy.mjs (--pr <pr.json> | --title <text>)
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// A marker is a whole word: whitespace (or the title's start) before it, whitespace or the end after it.
const MARKER_RE = /(^|\s)\[(squash|merge)\](?=\s|$)/g
// Anything else in square brackets that names a strategy: wrong case, padding, an unknown strategy, a lone bracket.
const MALFORMED_RE = /\[[^[\]]*\b(squash|merge|rebase)\b[^[\]]*\]?|\b(squash|merge|rebase)\b[^[\]]*\]/i
// Format characters (zero-width space and joiners, soft hyphen, BOM) render as nothing, so `[mer` + U+200B + `ge]`
// reads as a marker. They are dropped before the malformed check, and a token that only names a strategy once they
// are gone is malformed.
const INVISIBLE_RE = /\p{Cf}/gu
const hasControl = (text) => [...text].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)

export function evaluateTitleStrategy(title) {
  const errors = []
  const fail = (code, message) => ({ ok: false, strategy: null, errors: [...errors, { code, message }] })
  if (typeof title !== 'string' || !title.trim() || hasControl(title)) {
    return fail('invalid-title', 'PR title is missing, empty or holds control characters.')
  }
  const markers = [...title.matchAll(MARKER_RE)].map((m) => m[2])
  const rest = title.replace(MARKER_RE, '$1 ')
  const visible = rest.replace(INVISIBLE_RE, '')
  const malformed = MALFORMED_RE.exec(visible)
  if (malformed) {
    const hidden = visible === rest ? '' : ' (with invisible characters)'
    errors.push({
      code: 'malformed-strategy',
      message: `"${malformed[0].trim()}"${hidden} is not a strategy marker; write exactly [squash] or [merge].`,
    })
  }
  const kinds = [...new Set(markers)]
  if (kinds.length > 1) {
    errors.push({
      code: 'conflicting-strategy',
      message: `Title names both ${kinds.map((k) => `[${k}]`).join(' and ')}.`,
    })
  } else if (markers.length > 1) {
    errors.push({ code: 'duplicate-strategy', message: `Title repeats [${kinds[0]}] ${markers.length} times.` })
  } else if (markers.length === 1 && !title.trimEnd().endsWith(`[${kinds[0]}]`)) {
    errors.push({ code: 'strategy-not-last', message: `[${kinds[0]}] must end the title.` })
  } else if (markers.length === 0 && !malformed) {
    errors.push({ code: 'missing-strategy', message: 'Title must end with [squash] or [merge].' })
  }
  return errors.length ? { ok: false, strategy: null, errors } : { ok: true, strategy: kinds[0], errors }
}

export function formatReport(res) {
  return [
    `pr-title-strategy: ${res.ok ? `PASS (${res.strategy})` : 'FAIL'}`,
    ...res.errors.map((e) => `  ERROR [${e.code}] ${e.message}`),
  ].join('\n')
}

function readTitle(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag !== '--pr' && flag !== '--title') throw new Error(`Unknown flag: ${flag}`)
    if (i + 1 >= argv.length) throw new Error(`Missing value for ${flag}`)
    opts[flag] = argv[++i]
  }
  if ('--pr' in opts === '--title' in opts) throw new Error('Pass exactly one of --pr <file> or --title <text>')
  if ('--title' in opts) return opts['--title']
  const pr = JSON.parse(readFileSync(opts['--pr'], 'utf8'))
  if (!pr || typeof pr !== 'object' || Array.isArray(pr) || typeof pr.title !== 'string') {
    throw new Error('PR file must be a JSON object with a string "title"')
  }
  return pr.title
}

export function main(argv = process.argv.slice(2)) {
  let title
  try {
    title = readTitle(argv)
  } catch (err) {
    console.error(`pr-title-strategy: ${err instanceof Error ? err.message : String(err)}`)
    return 2
  }
  const res = evaluateTitleStrategy(title)
  const report = formatReport(res)
  console.log(report)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`)
  return res.ok ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
