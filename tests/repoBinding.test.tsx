// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RepoBinding } from '../src/components/RepoBinding'
import { api, type GithubBinding } from '../src/lib/api'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* RC-282 slice 1: the canvas bar shows the bound repo@branch, the short head
   SHA and when Doop last read it; nothing when no repo is bound. */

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

async function mount(binding: GithubBinding | null) {
  vi.spyOn(api, 'githubBinding').mockResolvedValue({ binding })
  await act(async () => root.render(<RepoBinding canvasId="cv1" />))
  return host.querySelector('[data-testid="repo-binding"]')
}

it('shows repo@branch, the short head SHA and the last sync', async () => {
  const badge = await mount(bound)
  expect(api.githubBinding).toHaveBeenCalledWith('cv1')
  expect(badge?.textContent).toContain('tevo-studio/sa004-vpn@main')
  expect(badge?.textContent).toContain('0123456')
  expect(badge?.textContent).toMatch(/synced/)
  expect(badge?.getAttribute('title')).toContain(SHA)
})

it('flags a failed read while keeping the last good SHA', async () => {
  const badge = await mount({ ...bound, error: 'GitHub API error 502' })
  expect(badge?.textContent).toContain('0123456')
  expect(badge?.getAttribute('title')).toContain('GitHub API error 502')
})

it('renders nothing for a canvas with no repo bound', async () => {
  expect(await mount(null)).toBeNull()
})
