import { readdirSync, readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('keeps emails, pages and free text out of server events', async () => {
  vi.stubEnv('POSTHOG_KEY', 'test-key')
  const post = vi.fn((_url: string, _init: { body: string }) => Promise.resolve(new Response()))
  vi.stubGlobal('fetch', post)
  const { capture } = await import('../server/analytics.ts')
  capture('user-1', 'agent_feedback_reported', {
    category: 'bug',
    by_rule: { overlap: 2 },
    message: 'the canvas Secret Roadmap broke',
    agent_name: 'Secret Roadmap',
    page: '/c/secret',
    client: 'person@example.com',
    $set: { email: 'person@example.com' },
  })
  const body = JSON.parse(post.mock.calls[0]![1].body) as { properties: unknown }
  expect(body.properties).toEqual({ category: 'bug', by_rule: { overlap: 2 } })
})

/* an event missing from the browser's list is silently never sent */
it('names every event the browser captures', async () => {
  const { sanitizeEvent } = await import('../src/lib/analyticsFilter.ts')
  const captured = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) => [...readFileSync(`src/${file}`, 'utf8').matchAll(/posthog\.capture\(([^,{)]+)/g)])
    .flatMap(([, name]) => [...name!.replace(/===\s*'\w+'/g, '').matchAll(/'([a-z_]+)'/g)].map((match) => match[1]!))
  expect(captured.length).toBeGreaterThan(100)
  const dropped = captured.filter((event) => !sanitizeEvent({ uuid: '1', event, properties: {} }))
  expect(dropped).toEqual([])
})
