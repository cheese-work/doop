import { describe, expect, it } from 'vitest'
import {
  MOUNT_META_NAME,
  buildStatusPath,
  isSafeMountPath,
  mountAppUrl,
  mountMarkerHtml,
  mountUrlWithScreen,
  parseBuildStatus,
  parseMountIndex,
  publishedBuildOf,
} from '../shared/mountApps.ts'

describe('parseMountIndex', () => {
  it('reads a flat list of { app, branch, updatedAt }', () => {
    expect(
      parseMountIndex([
        { app: 'shop', branch: 'design-cart', updatedAt: '2026-12-15T01:00:00Z' },
        { app: 'shop', branch: 'main' },
      ]),
    ).toEqual([
      {
        app: 'shop',
        branch: 'design-cart',
        mountUrl: '/api/mounts/apps/shop/design-cart/',
        updatedAt: '2026-12-15T01:00:00Z',
        screens: [],
      },
      { app: 'shop', branch: 'main', mountUrl: '/api/mounts/apps/shop/main/', updatedAt: null, screens: [] },
    ])
  })

  it('reads { apps: [{ app, branches: [...] }] } and { apps: { app: { branch: {...} } } }', () => {
    const expected = [
      { app: 'a', branch: 'b', mountUrl: '/api/mounts/apps/a/b/', updatedAt: '2026-01-01T00:00:00Z', screens: [] },
    ]
    expect(
      parseMountIndex({ apps: [{ app: 'a', branches: [{ branch: 'b', updatedAt: '2026-01-01T00:00:00Z' }] }] }),
    ).toEqual(expected)
    expect(parseMountIndex({ apps: { a: { b: { updatedAt: '2026-01-01T00:00:00Z' } } } })).toEqual(expected)
  })

  it('reads the live upstream index shape { generatedAt, mounts: [{ id, app, branch, mountUrl, updatedAt, meta }] }', () => {
    expect(
      parseMountIndex({
        generatedAt: '2026-12-15T00:00:00Z',
        mounts: [
          {
            id: 'shop--design-cart',
            app: 'shop',
            branch: 'design-cart',
            mountUrl: '/api/mounts/apps/shop/design-cart/',
            updatedAt: '2026-12-15T00:00:00Z',
            meta: { buildId: 'abc' },
          },
        ],
      }),
    ).toEqual([
      {
        app: 'shop',
        branch: 'design-cart',
        mountUrl: '/api/mounts/apps/shop/design-cart/',
        updatedAt: '2026-12-15T00:00:00Z',
        screens: [],
      },
    ])
  })

  it('reads the registered screen names from `screens` or `meta.screens`, trimmed and de-duplicated (CHE-13350)', () => {
    const [direct, viaMeta, junk, none] = parseMountIndex({
      mounts: [
        { app: 'a', branch: 'direct', screens: ['Home', ' ShortDrama ', 'Home', '', 7, null] },
        { app: 'a', branch: 'meta', meta: { screens: ['Checkout'] } },
        { app: 'a', branch: 'junk', screens: 'Home' },
        { app: 'a', branch: 'none' },
      ],
    })
    expect(direct?.screens).toEqual(['Home', 'ShortDrama'])
    expect(viaMeta?.screens).toEqual(['Checkout'])
    expect(junk?.screens).toEqual([])
    expect(none?.screens).toEqual([])
  })

  it('keeps an upstream mountUrl only when it is a safe mount path, otherwise builds one', () => {
    const [ok, bad] = parseMountIndex([
      { app: 'a', branch: 'b', mountUrl: '/api/mounts/apps/a/b/?x=1' },
      { app: 'a', branch: 'c', mountUrl: 'https://evil.test/x' },
    ])
    expect(ok?.mountUrl).toBe('/api/mounts/apps/a/b/?x=1')
    expect(bad?.mountUrl).toBe('/api/mounts/apps/a/c/')
  })

  it('skips malformed entries and returns [] for anything that is not an index', () => {
    expect(parseMountIndex([{ app: '', branch: 'b' }, { app: 'a' }, 7, null, { app: 'a', branch: 'b' }])).toHaveLength(
      1,
    )
    expect(parseMountIndex(null)).toEqual([])
    expect(parseMountIndex('nope')).toEqual([])
    expect(parseMountIndex({})).toEqual([])
  })

  it('percent-encodes app and branch so they stay one path segment', () => {
    expect(mountAppUrl('my app', 'design/cart')).toBe('/api/mounts/apps/my%20app/design%2Fcart/')
  })
})

describe('isSafeMountPath', () => {
  it.each([
    '/api/mounts/apps/a/b/',
    '/api/mounts/apps/a/b/?screen=cart',
    '/api/mounts/apps/a/b/index.html?screen=a%20b&v=1',
  ])('accepts %s', (p) => expect(isSafeMountPath(p)).toBe(true))

  it.each([
    'https://evil.test/api/mounts/x',
    '//evil.test/api/mounts/x',
    '/api/mounts/../secret',
    '/api/mounts/a/./b',
    '/api/mounts//x',
    '/api/mounts/%2e%2e/x',
    '/api/mounts/%252e/x',
    '/api/mounts/x\\y',
    '/api/mounts/x"onload="alert(1)',
    "/api/mounts/x'>",
    '/api/mounts/x<script>',
    '/api/mounts/a b',
    '/api/mounts/a\nb',
    'javascript:alert(1)',
    'data:text/html,<b>',
    '/api/other/x',
    '/api/mounts',
    '',
  ])('rejects %j', (p) => expect(isSafeMountPath(p)).toBe(false))

  it('rejects non-strings', () => {
    expect(isSafeMountPath(undefined as unknown as string)).toBe(false)
  })
})

describe('mountUrlWithScreen', () => {
  it('adds ?screen= (encoded) or & after an existing query, and leaves the url alone without a screen', () => {
    expect(mountUrlWithScreen('/api/mounts/apps/a/b/', 'Cart Page')).toBe('/api/mounts/apps/a/b/?screen=Cart%20Page')
    expect(mountUrlWithScreen('/api/mounts/apps/a/b/?v=1', 'cart')).toBe('/api/mounts/apps/a/b/?v=1&screen=cart')
    expect(mountUrlWithScreen('/api/mounts/apps/a/b/', '  ')).toBe('/api/mounts/apps/a/b/')
    expect(mountUrlWithScreen('/api/mounts/apps/a/b/', undefined)).toBe('/api/mounts/apps/a/b/')
  })

  it('encodes every character that is not safe in an attribute, apostrophes included', () => {
    expect(mountUrlWithScreen('/api/mounts/a/', `a'b"c<d>e f(g)!*`)).toBe(
      '/api/mounts/a/?screen=a%27b%22c%3Cd%3Ee%20f%28g%29%21%2A',
    )
  })

  it('replaces a screen already in the url', () => {
    expect(mountUrlWithScreen('/api/mounts/apps/a/b/?screen=old&v=1', 'new')).toBe(
      '/api/mounts/apps/a/b/?screen=new&v=1',
    )
  })
})

describe('mountMarkerHtml', () => {
  it('is the neutral extension-mount meta document the canvas detects, with a doop-mount comment', () => {
    expect(mountMarkerHtml('/api/mounts/apps/a/b/')).toBe(
      `<!doctype html><!-- doop-mount url="/api/mounts/apps/a/b/" --><html><head><meta name="${MOUNT_META_NAME}" content="/api/mounts/apps/a/b/"></head><body></body></html>`,
    )
  })

  it('refuses a url that is not a safe mount path', () => {
    expect(() => mountMarkerHtml('https://evil.test/x')).toThrow(/mount/)
    expect(() => mountMarkerHtml('/api/mounts/x"><script>')).toThrow(/mount/)
  })
})

describe('build state of a branch (RC-503)', () => {
  const now = Date.parse('2026-12-25T10:00:00Z')

  it('finds the status file where the builder writes it', () => {
    expect(buildStatusPath('Tevo-Studio/SA004-vpn', 'feature/RC-1 Home')).toBe(
      '/api/mounts/apps/_builds/status/tevo-studio-sa004-vpn/feature-rc-1-home/status.json',
    )
  })

  it.each(['queued', 'building', 'ready', 'failed'] as const)('reads a %s status', (state) => {
    const file = { state, sha: 'a'.repeat(40), updatedAt: '2026-12-25T09:00:00Z', staleAfter: '2026-12-25T11:00:00Z' }
    expect(parseBuildStatus(file, now)).toMatchObject({ state, sha: 'a'.repeat(40) })
  })

  it('reads a build that stopped reporting as failed, and anything else as nothing', () => {
    expect(parseBuildStatus({ state: 'building', staleAfter: '2026-12-25T09:59:00Z' }, now)).toMatchObject({
      state: 'failed',
      stopped: true,
    })
    expect(parseBuildStatus({ state: 'done' }, now)).toBeUndefined()
    expect(parseBuildStatus('<html>', now)).toBeUndefined()
  })

  it("matches a branch's published build by the status file, else by the branch and repository name", () => {
    const apps = parseMountIndex([
      { app: 'sa004', branch: 'main' },
      { app: 'ev010', branch: 'main' },
    ])
    expect(publishedBuildOf(apps, 'tevo-studio/sa004-vpn', 'main')?.app).toBe('sa004')
    expect(publishedBuildOf(apps, 'tevo-studio/other', 'main')).toBeUndefined()
    const status = { state: 'ready' as const, mount: { app: 'ev010', branch: 'main' } }
    expect(publishedBuildOf(apps, 'tevo-studio/sa004-vpn', 'main', status)?.app).toBe('ev010')
  })
})
