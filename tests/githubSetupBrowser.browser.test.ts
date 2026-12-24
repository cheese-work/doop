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
})
