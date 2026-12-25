// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

/* the dashboard rail loads the whole shell; the page body is under test */
vi.mock('../src/components/AppRail', () => ({ AppRail: () => null, railLayout: '' }))
import { Changelog } from '../src/pages/Changelog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const deploy = (sha: string, previousKnown: boolean) => ({
  sha,
  label: null,
  at: '2026-12-01T00:00:00Z',
  notes: { feat: [`Note of ${sha}.`], improve: [], fix: [] },
  unnoted: 0,
  previousKnown,
})

async function open(changelog: Promise<unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url === '/api/version'
        ? Promise.resolve({ ok: true, json: async () => ({ label: 'x', commit: 'bbbbbbbb', build: 'x' }) })
        : changelog.then((body) => ({ json: async () => body })),
    ),
  )
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () => root.render(<Changelog />))
  const states = () => [...container.querySelectorAll('[data-state]')].map((el) => el.getAttribute('data-state'))
  return { container, states, close: () => act(() => root.unmount()) }
}

afterEach(() => vi.unstubAllGlobals())

it('shows neither releases nor the empty state while loading', async () => {
  const page = await open(new Promise(() => {}))
  expect(page.states()).toEqual([])
  expect(page.container.textContent).not.toContain('No changelog')
  page.close()
})

it('shows the empty state for a build without data', async () => {
  const page = await open(Promise.reject(new SyntaxError('<!doctype html>')))
  expect(page.container.textContent).toContain('No changelog')
  page.close()
})

it('marks the running deploy live and the one before it previous', async () => {
  const page = await open(
    Promise.resolve({ deploys: [deploy('bbbbbbbbbb', true), deploy('aaaaaaaaaa', false)], releases: [] }),
  )
  expect(page.states()).toEqual(['live', 'previous'])
  page.close()
})

it('marks no previous when the deploy before the running one is not known', async () => {
  const page = await open(
    Promise.resolve({ deploys: [deploy('bbbbbbbbbb', false), deploy('aaaaaaaaaa', false)], releases: [] }),
  )
  expect(page.states()).toEqual(['live', 'older'])
  page.close()
})
