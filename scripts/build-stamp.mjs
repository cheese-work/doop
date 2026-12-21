#!/usr/bin/env node
// The fork build stamp: `<upstream version>-YYYYMMDD-HHMM`, the time in ICT (Asia/Ho_Chi_Minh, UTC+7, no DST).
// image.yml runs this ONCE per build and hands the result to the image (DOOP_BUILD build arg) and to the
// candidate manifest, so /healthz, Settings, /api/version and the release metadata all show the same stamp.
// Nothing downstream recomputes it. Usage: node scripts/build-stamp.mjs  → prints `version=`, `build=`, `label=`.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ict = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function ictBuildStamp(at) {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw new Error('build stamp needs a valid Date')
  const p = Object.fromEntries(ict.formatToParts(at).map((part) => [part.type, part.value]))
  return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}`
}

export const isUpstreamVersion = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(v)

export function readUpstreamVersion(file = new URL('../package.json', import.meta.url)) {
  const { version } = JSON.parse(readFileSync(file, 'utf8'))
  if (!isUpstreamVersion(version)) throw new Error(`package.json version is not a semver: "${version}"`)
  return version
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = readUpstreamVersion()
  const build = ictBuildStamp(new Date())
  process.stdout.write(`version=${version}\nbuild=${build}\nlabel=${version}-${build}\n`)
}
