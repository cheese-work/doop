#!/usr/bin/env node
// Required browser regressions (RC-168): every CI shard's vitest JSON report must be present and the suites
// below must have run in full, so a missing Chrome (describe.skipIf), a skip or a renamed test fails CI.
// Usage: node scripts/ci/required-suites.mjs --shards <n> <report.json>...
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** File -> titles that must pass. Every test in a listed file must pass: none skipped, todo or failed. */
export const REQUIRED = {
  'tests/prototypeBrowser.test.ts': [
    'renders a 375×810 mounted screen without blank clipping across 3 full cycles of modes, navigation, resize and reopen (RC-53)',
    'keeps hidden booting mounts inert and loading feedback centered until mount:ready (RC-53)',
  ],
}

const relPath = (name) => {
  const norm = String(name).replace(/\\/g, '/')
  const at = norm.lastIndexOf('/tests/')
  return at >= 0 ? norm.slice(at + 1) : norm
}

export function checkRequiredSuites(reports, { shards, required = REQUIRED }) {
  const errors = []
  if (!Number.isInteger(shards) || shards < 1) errors.push('--shards must be a positive integer')
  else if (reports.length !== shards) errors.push(`expected ${shards} shard reports, found ${reports.length}`)
  const byFile = new Map()
  for (const report of reports) {
    if (!report || !Array.isArray(report.testResults)) {
      errors.push('malformed vitest JSON report (no testResults)')
      continue
    }
    for (const file of report.testResults) {
      const rel = relPath(file?.name)
      byFile.set(rel, [
        ...(byFile.get(rel) ?? []),
        ...(Array.isArray(file?.assertionResults) ? file.assertionResults : []),
      ])
    }
  }
  const lines = []
  for (const [file, titles] of Object.entries(required)) {
    const tests = byFile.get(file)
    if (!tests) {
      errors.push(`${file}: missing from every shard report`)
      continue
    }
    const notPassed = tests.filter((t) => t?.status !== 'passed')
    for (const t of notPassed) errors.push(`${file}: "${t?.title}" ${t?.status ?? 'has no status'}`)
    if (!tests.length) errors.push(`${file}: ran no tests`)
    for (const title of titles) {
      if (!tests.some((t) => t?.title === title)) errors.push(`${file}: required test "${title}" is missing`)
    }
    lines.push(`${file}: ${tests.length - notPassed.length}/${tests.length} passed, ${titles.length} required`)
  }
  return { ok: errors.length === 0, errors, lines }
}

export function main(argv = process.argv.slice(2)) {
  let shards = NaN
  const files = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--shards') shards = /^[1-9]\d*$/.test(argv[i + 1] ?? '') ? Number(argv[++i]) : -1
    else files.push(argv[i])
  }
  const reports = []
  const errors = []
  for (const file of files) {
    try {
      reports.push(JSON.parse(readFileSync(file, 'utf8')))
    } catch (err) {
      errors.push(`${file}: unreadable report (${err instanceof Error ? err.message : String(err)})`)
    }
  }
  const res = checkRequiredSuites(reports, { shards })
  res.errors.unshift(...errors)
  for (const line of res.lines) console.log(line)
  for (const err of res.errors) console.error(`FAIL ${err}`)
  const ok = res.errors.length === 0
  console.log(`required-suites: ${ok ? 'PASS' : 'FAIL'}`)
  return ok ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
