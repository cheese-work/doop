// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RepoBinding } from '../src/components/RepoBinding'
import { api, type GithubBinding } from '../src/lib/api'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* RC-282 slice 1: the Layers panel footer shows the bound repo@branch, the
   short head SHA with when it was checked, and when an import last synced;
   nothing when no repo is bound. Layout A of the approved design (canvas
   adlL0H0xq0 v1797850027692, "Aligned icons"): one row per value, each led by
   a glyph hidden from assistive technology. */

const SHA = '0123456789abcdef0123456789abcdef01234567'
const bound: GithubBinding = {
  id: 'conn1',
  canvasId: 'cv1',
  repo: 'tevo-studio/sa004-vpn',
  branch: 'main',
  createdAt: 1,
  lastSyncedAt: null,
  via: 'app',
  sha: SHA,
  checkedAt: Date.now(),
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const footer = () => host.querySelector('[data-testid="repo-binding"]')
const text = (attr: string) => host.querySelector(`[${attr}]`)?.textContent

async function mount(binding: GithubBinding | null) {
  vi.spyOn(api, 'githubBinding').mockResolvedValue({ binding })
  await act(async () => root.render(<RepoBinding canvasId="cv1" />))
  return footer()
}

it('shows repo@branch, the short head SHA and when the head was checked', async () => {
  const el = await mount(bound)
  expect(api.githubBinding).toHaveBeenCalledWith('cv1')
  expect(text('data-binding-repo')).toBe('tevo-studio/sa004-vpn')
  expect(text('data-binding-branch')).toBe('main')
  expect(el?.getAttribute('title')).toContain('tevo-studio/sa004-vpn@main')
  expect(text('data-binding-sha')).toBe('0123456')
  expect(text('data-binding-checked')).toBe('head checked just now')
  expect(el?.getAttribute('title')).toContain(SHA)
})

it('leads each row with a glyph hidden from assistive technology', async () => {
  await mount({ ...bound, lastSyncedAt: Date.now() })
  const rows = [...host.querySelectorAll('[data-binding-row]')]
  expect(rows.map((r) => r.getAttribute('data-binding-row'))).toEqual(['repo', 'branch', 'head', 'synced'])
  for (const row of rows) {
    const glyph = row.firstElementChild
    expect(glyph?.tagName.toLowerCase()).toBe('svg')
    expect(glyph?.getAttribute('aria-hidden')).toBe('true')
  }
})

it('has no sync row until an import has landed, however fresh the head check', async () => {
  const el = await mount({ ...bound, lastSyncedAt: null, checkedAt: Date.now() })
  expect(host.querySelector('[data-binding-synced]')).toBeNull()
  expect(el?.textContent).not.toMatch(/synced/i)
  expect(el?.getAttribute('title')).not.toMatch(/synced/i)
})

it('shows the last import sync apart from a fresh head check', async () => {
  await mount({ ...bound, lastSyncedAt: Date.now() - 3 * 3_600_000, checkedAt: Date.now() })
  expect(text('data-binding-synced')).toBe('Synced 3h ago')
  expect(text('data-binding-checked')).toBe('head checked just now')
})

it('flags a failed read while keeping the last good SHA, naming the problem and the retry', async () => {
  const el = await mount({ ...bound, error: 'GitHub API error 502' })
  expect(text('data-binding-sha')).toBe('0123456')
  expect(text('data-binding-error')).toBe('GitHub unavailable (502). Doop retries within a minute.')
  expect(el?.getAttribute('title')).toContain('GitHub API error 502')
})

it('names a refused read apart from an outage', async () => {
  await mount({ ...bound, error: 'GitHub API error 404' })
  expect(text('data-binding-error')).toBe('GitHub refused the read (404). Doop retries within a minute.')
})

it('still says something useful for an error with no status', async () => {
  await mount({ ...bound, error: 'fetch failed' })
  expect(text('data-binding-error')).toBe('GitHub could not be read. Doop retries within a minute.')
})

it('renders nothing for a canvas with no repo bound', async () => {
  expect(await mount(null)).toBeNull()
})

/* the poll and a focus overlap: B asked first, C second */
it.each([
  ['newer answered first', true],
  ['older answered first', false],
])('never shows an older answer over a newer one (%s)', async (_, newerFirst) => {
  const answers: ((b: GithubBinding) => void)[] = []
  vi.spyOn(api, 'githubBinding').mockImplementation(
    () => new Promise((resolve) => answers.push((binding) => resolve({ binding }))),
  )
  await act(async () => root.render(<RepoBinding canvasId="cv1" />))
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(answers).toHaveLength(2)
  const [answerB, answerC] = answers
  const shaB = 'b'.repeat(40)
  const shaC = 'c'.repeat(40)
  if (newerFirst) {
    await act(async () => answerC!({ ...bound, sha: shaC }))
    await act(async () => answerB!({ ...bound, sha: shaB }))
  } else {
    await act(async () => answerB!({ ...bound, sha: shaB }))
    await act(async () => answerC!({ ...bound, sha: shaC }))
  }
  expect(text('data-binding-sha')).toBe('ccccccc')
})
