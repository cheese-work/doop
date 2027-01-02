import { describe, expect, it } from 'vitest'
import {
  appFramework,
  detectFramework,
  detectNative,
  detectScreens,
  githubFrameMarker,
  matchSelection,
  wrapRepoHtml,
} from '../server/github.ts'

/**
 * The GitHub import source's pure core: screen enumeration from framework
 * routing conventions, and the provenance marker round-trip through frame
 * HTML. No network, no server — the API-facing paths are thin wrappers over
 * these.
 */

const nextPkg = { dependencies: { next: '15.0.0', react: '18' } }

describe('framework detection', () => {
  it('recognizes the major stacks from dependencies', () => {
    expect(detectFramework(nextPkg)).toBe('next')
    expect(detectFramework({ devDependencies: { '@sveltejs/kit': '2' } })).toBe('sveltekit')
    expect(detectFramework({ dependencies: { astro: '4' } })).toBe('astro')
    expect(detectFramework({ dependencies: { express: '4' } })).toBeNull()
    expect(detectFramework(null)).toBeNull()
  })
})

describe('native app detection', () => {
  it('names an Android or Xcode project that has no web framework', () => {
    expect(detectNative(['app/src/main/AndroidManifest.xml', 'design/mock.html'], null)).toBe(true)
    expect(detectNative(['ios/App.xcodeproj/project.pbxproj'], null)).toBe(true)
    expect(detectNative(['android/app/src/main/AndroidManifest.xml'], 'next')).toBe(false)
    expect(detectNative(['node_modules/x/android/AndroidManifest.xml', 'index.html'], null)).toBe(false)
  })
})

describe('cross-platform app detection', () => {
  const android = 'android/app/src/main/AndroidManifest.xml'

  it('names React Native and Flutter instead of web React or a Kotlin app', () => {
    const rn = { dependencies: { 'react-native': '0.76', react: '18' } }
    expect(appFramework([android], rn)).toBe('react-native')
    expect(appFramework(['pubspec.yaml', android], null)).toBe('flutter')
    expect(appFramework([android], null)).toBeNull()
  })
})

describe('screen enumeration', () => {
  it('derives next.js app-router routes, dropping groups and slots', () => {
    const screens = detectScreens(
      [
        'app/page.tsx',
        'app/(marketing)/pricing/page.tsx',
        'app/dashboard/@modal/page.tsx',
        'app/blog/[slug]/page.tsx',
        'app/api/route.ts',
        'node_modules/somelib/app/page.tsx',
      ],
      nextPkg,
    )
    const pages = screens.filter((s) => s.kind === 'page')
    expect(pages.map((s) => s.route)).toEqual(['/', '/pricing', '/dashboard', '/blog/[slug]'])
    expect(pages.find((s) => s.route === '/blog/[slug]')!.dynamic).toBe(true)
    expect(pages.find((s) => s.route === '/')!.title).toBe('Home')
  })

  it('derives pages-router routes and skips api/_underscore files', () => {
    const screens = detectScreens(
      ['pages/index.tsx', 'pages/about.tsx', 'pages/api/hello.ts', 'pages/_app.tsx', 'pages/docs/setup.mdx'],
      nextPkg,
    )
    expect(screens.map((s) => s.route)).toEqual(['/', '/about', '/docs/setup'])
  })

  it('derives sveltekit routes', () => {
    const screens = detectScreens(['src/routes/+page.svelte', 'src/routes/settings/+page.svelte'], {
      dependencies: { '@sveltejs/kit': '2' },
    })
    expect(screens.map((s) => s.route)).toEqual(['/', '/settings'])
  })

  it('detects PascalCase component modules under components/ui dirs', () => {
    const screens = detectScreens(
      [
        'src/components/Button.tsx',
        'src/components/nav/NavBar.tsx',
        'src/ui/Card.jsx',
        'src/components/Button.test.tsx',
        'src/components/helpers.ts',
        'src/utils/Format.tsx',
      ],
      nextPkg,
    )
    expect(screens.filter((s) => s.kind === 'component').map((s) => s.title)).toEqual(['Button', 'NavBar', 'Card'])
  })

  it('sweeps storybook stories and plain html regardless of framework', () => {
    const screens = detectScreens(
      ['src/Button.stories.tsx', 'public/landing.html', 'dist/index.html', 'node_modules/x/y.html'],
      null,
    )
    expect(screens.map((s) => [s.kind, s.sourcePath])).toEqual([
      ['story', 'src/Button.stories.tsx'],
      ['static', 'public/landing.html'],
      ['static', 'dist/index.html'],
    ])
    expect(screens.every((s) => (s.kind === 'static' ? s.source === 'static' : s.source === 'placeholder'))).toBe(true)
  })
})

describe('provenance marker', () => {
  const conn = { id: 'c1', repo: 'acme/app', branch: 'main' }
  const screen = { kind: 'static' as const, route: '/public/landing.html', sourcePath: 'public/landing.html' }

  it('round-trips through wrapped repo HTML and strips active content', () => {
    const html = wrapRepoHtml(
      '<html><head><title>x</title></head><body onload="p()"><script>alert(1)</script><h1>hi</h1></body></html>',
      conn,
      screen,
    )
    expect(githubFrameMarker(html)).toEqual({ connectionId: 'c1', ...screen })
    expect(html).not.toContain('<script')
    expect(html).not.toContain('onload')
    expect(html).toContain('Content-Security-Policy')
    expect(html).toContain('https://raw.githubusercontent.com/acme/app/main/public/')
  })

  it('keeps $ replacement patterns in the branch name as written', () => {
    const html = wrapRepoHtml(
      '<html><head><title>x</title></head><body>hi</body></html>',
      {
        ...conn,
        branch: "a$`b$'c$$",
      },
      screen,
    )
    expect(html).toContain(
      '<base href="https://raw.githubusercontent.com/acme/app/a$`b$\'c$$/public/"><title>x</title></head><body>hi</body></html>',
    )
  })

  it('returns undefined for unmarked frames', () => {
    expect(githubFrameMarker('<html><body>plain</body></html>')).toBeUndefined()
  })

  it('escapes the branch and directory inside the base href', () => {
    const html = wrapRepoHtml(
      '<html><head></head><body>hi</body></html>',
      { ...conn, branch: 'a"><b>x&amp;' },
      { ...screen, sourcePath: 'my "site"/index.html' },
    )
    expect(html).toContain(
      '<base href="https://raw.githubusercontent.com/acme/app/a&quot;><b>x&amp;amp;/my &quot;site&quot;/"></head><body>hi</body>',
    )
  })
})

describe('selection matching', () => {
  const manifest = detectScreens(['pages/index.tsx', 'pages/about.tsx', 'public/landing.html'], nextPkg)

  it('resolves picks to manifest screens, taking lane and path from the manifest', () => {
    const { screens, rejected } = matchSelection(manifest, [
      { kind: 'page', route: '/about', sourcePath: 'pages/about.tsx', source: 'placeholder' },
    ])
    expect(rejected).toEqual([])
    expect(screens).toHaveLength(1)
    expect(screens[0]).toBe(manifest.find((s) => s.route === '/about'))
  })

  it('rejects entries not in the manifest — a crafted sourcePath cannot reach the repo', () => {
    const { screens, rejected } = matchSelection(manifest, [
      { kind: 'static', route: '/.env', sourcePath: '.env', source: 'static' },
      { kind: 'static', route: '/public/landing.html', sourcePath: 'public/landing.html', source: 'static' },
    ])
    expect(screens.map((s) => s.sourcePath)).toEqual(['public/landing.html'])
    expect(rejected).toEqual(['/.env'])
  })

  it('dedupes repeated picks and enforces bounds', () => {
    const pick = { kind: 'page', route: '/', sourcePath: 'pages/index.tsx' }
    expect(matchSelection(manifest, [pick, pick]).screens).toHaveLength(1)
    expect(() => matchSelection(manifest, [])).toThrow(/at least one/)
    expect(() => matchSelection(manifest, 'nope')).toThrow(/array/)
  })
})

describe('nested monorepo roots', () => {
  it('derives routes relative to the framework root, not the repo root', () => {
    const next = detectScreens(
      ['apps/web/app/page.tsx', 'apps/web/app/settings/page.tsx', 'apps/web/pages/about.tsx'],
      nextPkg,
    )
    expect(next.map((s) => s.route)).toEqual(['/', '/settings', '/about'])
    const svelte = detectScreens(['apps/web/src/routes/settings/+page.svelte'], {
      dependencies: { '@sveltejs/kit': '2' },
    })
    expect(svelte.map((s) => s.route)).toEqual(['/settings'])
    const remix = detectScreens(['apps/web/app/routes/_index.tsx', 'apps/web/app/routes/dashboard.tsx'], {
      dependencies: { '@remix-run/react': '2' },
    })
    expect(remix.map((s) => s.route)).toEqual(['/', '/dashboard'])
  })
})

/* ---- REST surface: access rules and validation, no GitHub network calls —
   a malformed repo name fails before any fetch leaves the server. */

import { createServer, type Server as HttpServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'

let server: Server

beforeAll(async () => {
  server = await startServer()
}, 70_000)

afterAll(() => server?.stop())

describe('github connection REST', () => {
  let owner: Client
  let stranger: Client
  let canvasId: string

  beforeAll(async () => {
    owner = new Client(server)
    stranger = new Client(server)
    await owner.signUp('gh-owner@test.dev', 'Owner')
    await stranger.signUp('gh-stranger@test.dev', 'Stranger')
    const canvas = await (await owner.post('/api/canvases', { name: 'Repo' })).json()
    canvasId = canvas.id
  })

  it('members can list connections; strangers cannot', async () => {
    expect((await stranger.get(`/api/canvases/${canvasId}/github`)).status).toBe(403)
    const res = await owner.get(`/api/canvases/${canvasId}/github`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
  })

  it('rejects malformed repo names and missing tokens before touching GitHub', async () => {
    const bad = await owner.post(`/api/canvases/${canvasId}/github`, { repo: 'not a repo', token: 'x' })
    expect(bad.status).toBe(400)
    expect((await bad.json()).error).toMatch(/GitHub link/)
    const noToken = await owner.post(`/api/canvases/${canvasId}/github`, { repo: 'acme/app', token: '  ' })
    expect(noToken.status).toBe(400)
  })

  it('404s analyze/import for unknown connections', async () => {
    expect((await owner.post(`/api/canvases/${canvasId}/github/nope/analyze`)).status).toBe(404)
    expect((await owner.post(`/api/canvases/${canvasId}/github/nope/import`, { screens: [] })).status).toBe(404)
    expect((await stranger.post(`/api/canvases/${canvasId}/github/nope/analyze`)).status).toBe(403)
  })
})

/* ---- connecting by the repo's link, against just enough of GitHub: acme/app
   on main, with a `feature/login` branch */

describe('github connect by link', () => {
  let fake: HttpServer
  let linked: Server
  let owner: Client
  let canvasId: string
  let homeHtml = '<h1>Committed home V1</h1>'
  const bulkPages = Array.from({ length: 32 }, (_, i) => `design/screen-${i}.html`)

  beforeAll(async () => {
    fake = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://fake').pathname
      const ok = (body: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (path === '/repos/acme/app') return ok({ default_branch: 'main' })
      if (path === '/repos/acme/app/branches/feature%2Flogin') return ok({ name: 'feature/login' })
      if (path === '/repos/acme/app/git/trees/main')
        return ok({
          tree: ['app/src/main/AndroidManifest.xml', 'design/home.html', 'design/missing.html', ...bulkPages].map(
            (path) => ({
              path,
              type: 'blob',
            }),
          ),
          truncated: false,
        })
      if (
        path === '/repos/acme/app/contents/design/home.html' ||
        path.startsWith('/repos/acme/app/contents/design/screen-')
      ) {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(homeHtml)
        return
      }
      res.writeHead(404).end()
    })
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve))
    linked = await startServer({ GITHUB_API_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}` })
    owner = new Client(linked)
    await owner.signUp('gh-linker@test.dev', 'Linker')
    canvasId = (await (await owner.post('/api/canvases', { name: 'Linked' })).json()).id
  }, 70_000)

  afterAll(async () => {
    await linked?.stop()
    fake?.close()
  })

  const connect = (repo: string, token = 'github_pat_one') =>
    owner.post(`/api/canvases/${canvasId}/github`, { repo, token })

  it('takes the link as pasted and the repo’s default branch', async () => {
    const res = await connect('https://github.com/acme/app')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ repo: 'acme/app', branch: 'main' })
  })

  it('connecting the same repo again replaces the credential instead of adding a connection', async () => {
    const list = async () => (await (await owner.get(`/api/canvases/${canvasId}/github`)).json()) as { id: string }[]
    const before = await list()
    const again = await (await connect('https://github.com/acme/app/tree/main', 'github_pat_two')).json()
    const after = await list()
    expect(after).toHaveLength(before.length)
    expect(again.id).toBe(before.find((conn) => conn.id === again.id)?.id)
  })

  it('finds a branch with a slash in a folder link', async () => {
    const res = await connect('https://github.com/acme/app/tree/feature/login/src/app')
    expect(await res.json()).toMatchObject({ repo: 'acme/app', branch: 'feature/login' })
  })

  it('imports both versions of committed HTML without AI and reuses unchanged retries', async () => {
    const { id } = await (await connect('acme/app')).json()
    const url = `/api/canvases/${canvasId}/github/${id}`
    const manifest = await (await owner.post(`${url}/analyze`, {})).json()
    expect(manifest.needsAgent).toBe(true)

    const html = manifest.screens.find((screen: { sourcePath: string }) => screen.sourcePath === 'design/home.html')
    const missing = manifest.screens.find(
      (screen: { sourcePath: string }) => screen.sourcePath === 'design/missing.html',
    )
    const batch = manifest.screens.filter((screen: { sourcePath: string }) => bulkPages.includes(screen.sourcePath))
    const imported = await owner.post(`${url}/import`, { screens: [html, ...batch, missing], design_system: true })
    expect(imported.status).toBe(200)
    const result = await imported.json()
    expect(result).toMatchObject({
      cards: [],
      failures: [{ route: missing.route, error: expect.stringContaining('404') }],
      needsAgent: true,
    })
    expect(result.runner).toBeUndefined()
    expect(new Set(result.frames).size).toBe(33)
    const canvas = await (await owner.get(`/api/canvases/${canvasId}`)).json()
    expect(canvas.frames.find((frame: { id: string }) => frame.id === result.frames[0])?.html).toContain(
      '<h1>Committed home V1</h1>',
    )

    const retry = () => owner.post(`${url}/import`, { screens: [html], design_system: false })
    for (const res of await Promise.all([retry(), retry()])) {
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ frames: [result.frames[0]], cards: [], failures: [] })
    }
    const designSystem = await owner.post(`${url}/import`, { screens: [], design_system: true })
    expect(designSystem.status).toBe(403)
    expect(await designSystem.json()).toMatchObject({ error: 'resident_limit', used: 0 })

    homeHtml = '<h1>Committed home V2</h1>'
    const changed = await retry()
    expect(changed.status).toBe(200)
    const updated = await changed.json()
    expect(updated).toMatchObject({ frames: [expect.any(String)], cards: [], failures: [] })
    const refreshed = await (await owner.get(`/api/canvases/${canvasId}`)).json()
    expect(refreshed.frames.find((frame: { id: string }) => frame.id === updated.frames[0])?.html).toContain(homeHtml)
    expect(refreshed.frames.find((frame: { id: string }) => frame.id === result.frames[0])?.html).toContain(
      '<h1>Committed home V1</h1>',
    )
  })

  it('analysis says the repo is a native app, and whether anything can build an import', async () => {
    const id = (await (await connect('acme/app')).json()).id as string
    const analyze = async () => (await owner.post(`/api/canvases/${canvasId}/github/${id}/analyze`)).json()
    expect(await analyze()).toMatchObject({ native: true, needsAgent: true })

    await linked.stop({ keepData: true })
    linked = await startServer(
      { GITHUB_API_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`, RESIDENT_TASK_LIMIT: '1' },
      linked.dataDir,
    )
    expect((await analyze()).needsAgent).toBeUndefined()

    /* the pilot's import route always answers 409, so analysis says so first */
    const { id: userId } = await (await owner.get('/api/me')).json()
    const pilot = { [userId]: { url: 'http://127.0.0.1:1', token: 'x'.repeat(32) } }
    await linked.stop({ keepData: true })
    linked = await startServer(
      {
        GITHUB_API_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`,
        DOOP_GEMINI_CLOUD_WORKERS: JSON.stringify(pilot),
      },
      linked.dataDir,
    )
    expect(await analyze()).toMatchObject({ geminiPilot: true })
  }, 70_000)

  it('refuses a link to a branch the repo does not have', async () => {
    const res = await connect('https://github.com/acme/app/tree/nope')
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/no branch "nope"/)
  })
})
