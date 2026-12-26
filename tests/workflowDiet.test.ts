import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* RC-319: the fork retires the upstream CLA assistant (it ran on every PR event and left a red, non-required check on
   internal PRs such as doop#295) and the one-off CHE-5119 image build, which image.yml replaced. */
const DIR = '.github/workflows'
const files = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f))
const read = (f: string) => readFileSync(`${DIR}/${f}`, 'utf8')

describe('workflow diet (RC-319)', () => {
  it('runs no CLA assistant', () => {
    expect(existsSync(`${DIR}/cla.yml`)).toBe(false)
    for (const f of files) expect(read(f), f).not.toContain('contributor-assistant/')
  })

  it('builds and pushes the server image in image.yml only', () => {
    expect(existsSync(`${DIR}/image-build.yml`)).toBe(false)
    expect(files.filter((f) => read(f).includes('docker/build-push-action'))).toEqual(['image.yml'])
  })

  it('keeps the .context workflow docs free of the retired workflows', () => {
    for (const doc of ['.context/RELEASE.md', '.context/TECHSTACK.md']) {
      const body = readFileSync(doc, 'utf8')
      expect(body, doc).not.toContain('workflows/cla.yml')
      expect(body, doc).not.toContain('workflows/image-build.yml')
    }
  })
})
