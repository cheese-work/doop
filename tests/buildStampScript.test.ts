import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import packageJson from '../package.json' with { type: 'json' }
import { buildInfo } from '../shared/buildInfo.ts'
// @ts-expect-error plain .mjs script, no types
import { ictBuildStamp, readUpstreamVersion } from '../scripts/build-stamp.mjs'

/* RC-256: the fork build stamp <upstream version>-YYYYMMDD-HHMM is computed once at build time in ICT. */
describe('ictBuildStamp (fixed clock)', () => {
  it('formats the instant in ICT with zero padding', () => {
    expect(ictBuildStamp(new Date('2026-12-21T06:45:00Z'))).toBe('20261221-1345')
    expect(ictBuildStamp(new Date('2026-01-02T00:05:00Z'))).toBe('20260102-0705')
    expect(ictBuildStamp(new Date('2026-03-09T17:00:00Z'))).toBe('20260310-0000')
  })

  it('rolls the day over when UTC is still the previous day', () => {
    expect(ictBuildStamp(new Date('2026-12-31T17:00:00Z'))).toBe('20270101-0000')
    expect(ictBuildStamp(new Date('2026-12-31T16:59:00Z'))).toBe('20261231-2359')
  })

  it('refuses an invalid clock', () => {
    expect(() => ictBuildStamp(new Date('nope'))).toThrow()
  })

  it('agrees with the shared formatter the server uses for commit times', () => {
    const at = '2026-11-23T17:30:00Z'
    expect(ictBuildStamp(new Date(at))).toBe(buildInfo({ version: '1.0.0', commitTime: at }).build)
  })
})

describe('build-stamp CLI', () => {
  it('reads the version from package.json and prints a consistent label', () => {
    expect(readUpstreamVersion()).toBe(packageJson.version)
    const out = execFileSync(process.execPath, ['scripts/build-stamp.mjs'], { encoding: 'utf8' })
    const kv = Object.fromEntries(
      out
        .trim()
        .split('\n')
        .map((l) => l.split('=')),
    )
    expect(kv.version).toBe(packageJson.version)
    expect(kv.build).toMatch(/^\d{8}-\d{4}$/)
    expect(kv.label).toBe(`${kv.version}-${kv.build}`)
  })
})

describe('the build stamp is computed once and only passed on', () => {
  const image = readFileSync('.github/workflows/image.yml', 'utf8')
  const dockerfile = readFileSync('Dockerfile', 'utf8')

  it('image.yml runs the script once and feeds the image and the manifest from it', () => {
    expect(image.match(/build-stamp\.mjs/g)).toHaveLength(1)
    expect(image).toMatch(/DOOP_BUILD=\$\{\{ steps\.fork\.outputs\.build \}\}/)
    expect(image).toMatch(/BUILD: \$\{\{ steps\.fork\.outputs\.build \}\}/)
    expect(image).toMatch(/org\.opencontainers\.image\.version=\$\{\{ steps\.fork\.outputs\.label \}\}/)
  })

  it('the Dockerfile only reads the stamp (ARG to ENV), never runs date', () => {
    expect(dockerfile).toMatch(/ARG DOOP_BUILD=\n/)
    expect(dockerfile).toMatch(/RUN .*"\$DOOP_BUILD".*> \/app\/BUILD/)
    // a file beside /app/REVISION, not an ENV a runtime setting could replace
    expect(dockerfile).not.toMatch(/ENV .*DOOP_BUILD/)
    expect(dockerfile).not.toMatch(/\bdate\b\s+[+-]/)
  })
})
