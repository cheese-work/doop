import { beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

/**
 * The import modal's GitHub step when the server has no GitHub App: the
 * unavailable App must be explained (naming the env vars it lacks), not hidden
 * behind a bare token form, and a configured App must show Connect GitHub.
 */
describe.skipIf(!findBrowserPath())('github import step', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  let page: Page
  beforeEach(async () => {
    page = await pages.open()
    await page.setViewport({ width: 1200, height: 800 })
  })

  async function openGithubStep(appInfo: Record<string, unknown>): Promise<void> {
    await prepareCanvasPage(page, { '/api/github/app': appInfo, '/api/canvases/c/github': [] })
    await showCanvasPage(
      page,
      [canvasFrame({ id: 'f', name: 'F', x: 0, y: 0, width: 200, height: 200 })],
      '?import=github',
    )
    await page.waitForSelector('input[type="password"], button')
  }

  it('explains the missing App setup and offers the token form', async () => {
    await openGithubStep({
      enabled: false,
      slug: '',
      missing: ['GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY'],
      invalid: [],
    })
    const notice = await page.waitForSelector('[data-testid="github-app-unavailable"]')
    const text = await notice!.evaluate((el) => el.textContent ?? '')
    expect(text).toContain('GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY')
    expect(await page.$('input[type="password"]')).not.toBeNull()
    const buttons = await page.$$eval('button', (els) => els.map((b) => b.textContent ?? ''))
    expect(buttons).not.toContain('Connect GitHub')
  })

  it('shows Connect GitHub and no notice when the App is configured', async () => {
    await openGithubStep({ enabled: true, slug: 'doop-import' })
    await page.waitForFunction(() =>
      [...document.querySelectorAll('button')].some((b) => b.textContent === 'Connect GitHub'),
    )
    expect(await page.$('[data-testid="github-app-unavailable"]')).toBeNull()
  })

  const account = (installationId: string, login: string, repos: string[]) => ({
    installationId,
    account: login,
    organization: login !== 'me',
    allRepos: login === 'me',
    manageUrl: `https://github.com/settings/installations/${installationId}`,
    repos: repos.map((name) => ({ fullName: `${login}/${name}`, private: false })),
  })

  async function openPicker(accounts: unknown[]): Promise<void> {
    await prepareCanvasPage(page, {
      '/api/github/app': { enabled: true, slug: 'doop-import' },
      '/api/canvases/c/github': [],
      '/api/canvases/c/github/app/repos': accounts,
    })
    await showCanvasPage(
      page,
      [canvasFrame({ id: 'f', name: 'F', x: 0, y: 0, width: 200, height: 200 })],
      '?ghInstall=pass',
    )
    await page.waitForSelector('[data-testid="github-account"]')
  }

  const accountTexts = () =>
    page.$$eval('[data-testid="github-account"]', (els) => els.map((el) => el.textContent ?? ''))

  it('groups repositories under each account and offers another organisation', async () => {
    await openPicker([account('1', 'me', ['site']), account('2', 'acme', [])])
    const [mine, acme] = await accountTexts()
    expect(mine).toContain('me')
    expect(mine).toContain('All repositories')
    expect(mine).toContain('site')
    expect(acme).toContain('Selected repositories')
    expect(acme).toContain('No repositories')
    const links = await page.$$eval('a', (els) => els.map((a) => [a.textContent, a.getAttribute('href')]))
    expect(links).toContainEqual(['Connect another organisation', '/api/canvases/c/github/app/install'])
    expect(links).toContainEqual(['Change access on GitHub', 'https://github.com/settings/installations/1'])
    /* search is there however short the list is */
    expect(await page.$('input[type="search"]')).not.toBeNull()
  })

  it('lists repositories from a remembered sign-in, and drops them on Disconnect GitHub', async () => {
    await prepareCanvasPage(page, {
      '/api/github/app': { enabled: true, slug: 'doop-import' },
      '/api/canvases/c/github': [],
      '/api/canvases/c/github/app/resume': { pass: 'remembered', remembered: true },
      '/api/canvases/c/github/app/repos': [account('1', 'me', ['site'])],
      '/api/github/app/login': { ok: true },
    })
    /* no ghInstall: nobody came back from GitHub just now */
    await showCanvasPage(page, [canvasFrame({ id: 'f', name: 'F', x: 0, y: 0, width: 200, height: 200 })], '?import=1')
    await page.locator('::-p-text(GitHub)').click()
    await page.waitForSelector('[data-testid="github-account"]')
    await page.locator('::-p-text(Disconnect GitHub)').click()
    await page.waitForSelector('::-p-text(Connect GitHub)')
    expect(await page.$('[data-testid="github-account"]')).toBeNull()
  })

  it.each([
    { pass: null, width: 1440 },
    { pass: null, width: 390 },
    { pass: 'remembered', width: 1440 },
    { pass: 'remembered', width: 390 },
  ])('keeps Disconnect available without a repository list ($pass, $width px)', async ({ pass, width }) => {
    await page.setViewport({ width, height: 900 })
    await prepareCanvasPage(page, {
      '/api/github/app': { enabled: true, slug: 'doop-import' },
      '/api/canvases/c/github': [],
      '/api/canvases/c/github/app/resume': { pass, remembered: true },
      '/api/github/app/login': { ok: true },
    })
    if (pass) {
      await page.evaluateOnNewDocument(() => {
        const real = window.fetch
        window.fetch = (input, init) =>
          String(input).includes('/github/app/repos')
            ? Promise.resolve(new Response('{}', { status: 503 }))
            : real(input, init)
      })
    }
    await showCanvasPage(
      page,
      [canvasFrame({ id: 'f', name: 'F', x: 0, y: 0, width: 200, height: 200 })],
      '?import=github',
    )
    await page.locator('::-p-text(Disconnect GitHub)').click()
    await page.waitForFunction(
      () => ![...document.querySelectorAll('button')].some((b) => b.textContent === 'Disconnect GitHub'),
    )
    expect(await page.$('[data-testid="github-account"]')).toBeNull()
  })

  it.each([1440, 390])('ignores a repository list that finishes after Disconnect at %s px', async (width) => {
    await page.setViewport({ width, height: 900 })
    await prepareCanvasPage(page, {
      '/api/github/app': { enabled: true, slug: 'doop-import' },
      '/api/canvases/c/github': [],
      '/api/canvases/c/github/app/resume': { pass: 'remembered', remembered: true },
      '/api/github/app/login': { ok: true },
    })
    await page.evaluateOnNewDocument(() => {
      const real = window.fetch
      const delayed = window as typeof window & { releaseRepos?: () => void }
      window.fetch = (input, init) =>
        String(input).includes('/github/app/repos')
          ? new Promise<Response>((resolve) => {
              delayed.releaseRepos = () =>
                resolve(
                  new Response(
                    JSON.stringify([
                      {
                        installationId: '1',
                        account: 'me',
                        organization: false,
                        allRepos: true,
                        manageUrl: 'https://github.com/settings/installations/1',
                        repos: [{ fullName: 'me/site', private: false }],
                      },
                    ]),
                  ),
                )
            })
          : real(input, init)
    })
    await showCanvasPage(
      page,
      [canvasFrame({ id: 'f', name: 'F', x: 0, y: 0, width: 200, height: 200 })],
      '?import=github',
    )
    await page.waitForFunction(() => !!(window as typeof window & { releaseRepos?: () => void }).releaseRepos)
    await page.locator('::-p-text(Disconnect GitHub)').click()
    await page.waitForFunction(
      () => ![...document.querySelectorAll('button')].some((b) => b.textContent === 'Disconnect GitHub'),
    )
    await page.evaluate(async () => {
      ;(window as typeof window & { releaseRepos?: () => void }).releaseRepos!()
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })
    expect(await page.$('[data-testid="github-account"]')).toBeNull()
    const buttons = await page.$$eval('button', (els) => els.map((b) => b.textContent ?? ''))
    expect(buttons).toContain('Connect GitHub')
    expect(buttons).not.toContain('Disconnect GitHub')
  })

  it('says "Connecting…" on the clicked repository only', async () => {
    await openPicker([account('1', 'me', ['one', 'two'])])
    await page.evaluate(() => {
      const real = window.fetch
      window.fetch = (input, init) => (init?.method === 'POST' ? new Promise<Response>(() => {}) : real(input, init))
    })
    await page.click('[data-slot="choice-row"]')
    await page.waitForFunction(() => document.querySelector('[data-slot="choice-row"]:disabled'))
    const rows = await page.$$eval('[data-slot="choice-row"]', (els) => els.map((el) => el.textContent ?? ''))
    expect(rows[0]).toContain('Connecting…')
    expect(rows[1]).not.toContain('Connecting…')
  })

  it('filters the list by typing', async () => {
    const names = Array.from({ length: 9 }, (_, i) => `repo-${i}`)
    await openPicker([account('1', 'me', names), account('2', 'acme', ['wanted'])])
    await page.type('input[type="search"]', 'acme/want')
    const texts = await accountTexts()
    expect(texts).toHaveLength(1)
    expect(texts[0]).toContain('wanted')
    await page.type('input[type="search"]', 'zzz')
    await page.waitForFunction(() => document.body.textContent?.includes('No repository matches'))
  })

  const screen = (kind: string, path: string) => ({
    kind,
    route: path,
    sourcePath: path,
    title: path,
    dynamic: false,
    source: kind === 'static' ? 'static' : 'placeholder',
  })

  /** Opens the review of an already connected repository and reads its status lines. */
  async function reviewStatus(manifest: Record<string, unknown>, frames = 0): Promise<string> {
    const connection = { id: 'conn', repo: 'me/app', branch: 'main', createdAt: 1 }
    await prepareCanvasPage(page, {
      '/api/github/app': { enabled: true, slug: 'doop-import' },
      '/api/canvases/c/github': [{ ...connection, frames }],
      '/api/canvases/c/github/conn/analyze': {
        connection,
        framework: null,
        screens: [screen('static', 'a.html')],
        truncated: false,
        ...manifest,
      },
    })
    await showCanvasPage(page, [canvasFrame({ id: 'f', name: 'F', x: 0, y: 0, width: 200, height: 200 })], '?import=1')
    await page.locator('::-p-text(GitHub)').click()
    await page.locator('::-p-text(me/app)').click()
    const status = await page.waitForSelector('[data-testid="github-review-status"]')
    return status!.evaluate((el) => el.textContent ?? '')
  }

  it('says what connecting did before anything is imported, and why nothing may build', async () => {
    const text = await reviewStatus({ native: true, needsAgent: true })
    expect(text).toContain('me/app is connected. 1 screen found.')
    expect(text).toContain('Nothing is on the canvas until you choose what to import.')
    expect(text).toContain('native app')
    expect(text).toContain('No AI is connected yet')
  })

  it('does not call the canvas empty when the repository already has frames', async () => {
    const text = await reviewStatus({ framework: 'flutter', geminiPilot: true }, 2)
    expect(text).toContain('me/app is connected.')
    expect(text).not.toContain('Nothing is on the canvas')
    expect(text).toContain('React Native or Flutter')
    expect(text).toContain('Gemini cloud pilot')
  })

  it('counts the screens the list shows, not the pages it hides', async () => {
    const screens = [screen('component', 'Button.tsx'), screen('story', 'Card.stories.tsx'), screen('page', '/')]
    expect(await reviewStatus({ screens })).toContain('2 screens found.')
  })
})
