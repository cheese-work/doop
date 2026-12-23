import { readdirSync } from 'node:fs'
import { matchesGlob } from 'node:path'
import { describe, expect, it } from 'vitest'
import config from '../vite.config'

/* RC-341: the files that drive the shared Chromium timed out at random on 4-vCPU CI runners while they shared the
   CPU with three-wide server tests. They must run as their own later group, at most two at a time. */

type Project = {
  test: {
    name: string
    include?: string[]
    exclude?: string[]
    maxWorkers?: number
    fileParallelism?: boolean
    sequence?: { groupOrder?: number }
  }
}

const projects = (config.test?.projects ?? []) as Project[]
const project = (name: string) => projects.find((p) => p.test.name === name)?.test
const owns = (p: Project['test'], file: string) =>
  (p.include ?? ['tests/**/*.test.ts']).some((glob) => matchesGlob(file, glob)) &&
  !(p.exclude ?? []).some((glob) => matchesGlob(file, glob))
const owners = (file: string) => projects.filter((p) => owns(p.test, file)).map((p) => p.test.name)

const testFiles = readdirSync('tests')
  .filter((name) => name.endsWith('.test.ts'))
  .map((name) => `tests/${name}`)
const browserFiles = testFiles.filter((file) => file.endsWith('Browser.test.ts'))

describe('vitest groups (RC-341)', () => {
  it('runs every browser file in exactly one project, never in the three-wide parallel one', () => {
    expect(browserFiles.length).toBeGreaterThan(50)
    for (const file of browserFiles) {
      const names = owners(file)
      expect(names, file).toHaveLength(1)
      expect(names[0], file).not.toBe('parallel')
    }
  })

  it('runs the browser group after the rest of the suite, at most two files at a time', () => {
    const browser = project('browser')
    expect(browser?.maxWorkers).toBe(2)
    expect(browser?.sequence?.groupOrder ?? 0).toBeGreaterThan(project('parallel')?.sequence?.groupOrder ?? 0)
  })

  it('keeps the clipboard files one at a time and every other file in the parallel project (control)', () => {
    expect(project('clipboard')?.fileParallelism).toBe(false)
    for (const file of testFiles.filter((f) => !f.endsWith('Browser.test.ts')))
      expect(owners(file), file).toEqual(['parallel'])
    expect(owners('tests/canvasClipboardBrowser.test.ts')).toEqual(['clipboard'])
  })
})
