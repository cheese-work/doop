import { describe, expect, it } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import type { ElementComment } from '../shared/types'
import { canvasFrame, prepareCanvasPage, showCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('mounted branch navigation', () => {
  const pages = pagePerTest()

  it.each([1440, 390])('keeps branch navigation inside Pages at %d px', async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: 844 })
    const frame = {
      ...canvasFrame({ id: 'home', name: 'Home', x: 0, y: 0, width: 390, height: 844 }),
      html: mountMarkerHtml('/api/mounts/apps/sa004/main/?screen=Home'),
    }
    let pageWrites = 0
    let screenWrites = 0
    page.on('request', (request) => {
      if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/canvases/c/pages') {
        pageWrites++
        const { pages } = JSON.parse(request.postData()!)
        void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(pages) })
      }
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/canvases/c/frames') screenWrites++
    })
    await prepareCanvasPage(page, {
      '/api/mounts/apps/index.json': [
        { app: 'sa004', branch: 'main', screens: ['Home'] },
        { app: 'sa004', branch: 'release/1.2.1', screens: ['Home'] },
      ],
    })
    const unopened = {
      ...canvasFrame({ id: 'release-home', name: 'Home', x: 30, y: 20, width: 390, height: 844 }),
      pageId: 'release',
      html: '',
      mountSource: { app: 'sa004', branch: 'release/1.2.1' },
    }
    await showCanvasPage(page, [frame, unopened], '', {
      pages: [
        { id: 'main', name: 'SA004 / main' },
        { id: 'release', name: 'Existing release' },
      ],
    })
    const controls = '[data-mount-branch-pill], [data-testid^="mount-branch-"], [data-branch-navigation]'
    const assertScoped = async () => {
      const offenders = await page.$$eval(controls, (elements) =>
        elements.filter((element) => !element.closest('[data-slot="pages-panel"]')).map((element) => element.outerHTML),
      )
      expect(offenders).toEqual([])
    }
    await assertScoped()
    await page.evaluate(() => window.canvasPageHarness.connect())
    if (width === 390) {
      await page.keyboard.press('Escape')
      await page.locator('::-p-aria(Canvas actions)').click()
      await page.locator('::-p-aria(Layers)').click()
      await page.waitForSelector('[data-slot="sheet-overlay"]', { hidden: true })
    }
    await page.locator('[data-slot="pages-panel"] button[aria-label="Add page"]').click()
    await assertScoped()
    await page.locator('::-p-aria(Branch page)').click()
    await page.locator('::-p-aria(release/1.2.1)').click()
    await page.locator('::-p-aria(Open branch page)').click()
    await page.waitForSelector('[data-page-id="release"] [aria-current="page"]')
    expect(pageWrites).toBe(0)
    expect(screenWrites).toBe(0)
    await page.locator('[data-slot="pages-panel"] button[aria-label="Add page"]').click()
    await page.locator('::-p-aria(Custom flow)').click()
    await page.type('input[aria-label="Page name"]', 'Connection review')
    await page.locator('::-p-aria(release/1.2.1)').click()
    await page.locator('::-p-aria(Create flow)').click()
    await page.waitForFunction(() =>
      document
        .querySelector('[data-page-id]:last-child [aria-current="page"]')
        ?.textContent?.includes('Connection review'),
    )
    expect(await page.$eval('[data-page-id]:last-child', (row) => row.textContent)).toContain('SA004 / release/1.2.1')
    expect(await page.evaluate(() => window.canvasPageHarness.frameHtml('home'))).toContain('/sa004/main/')
    await assertScoped()
  })
  it.each([
    ['recorded', { kind: 'branch', app: 'sa004', branch: 'main' } as const, false],
    ['unrecorded', undefined, true],
  ])('shows the expected provenance for a frame link on a %s page', async (_kind, mount, showsUnknown) => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 844 })
    const frame = {
      ...canvasFrame({ id: 'home', name: 'Home', x: 30, y: 20, width: 390, height: 844 }),
      html: mountMarkerHtml('/api/mounts/apps/sa004/main/?screen=Home'),
    }
    await prepareCanvasPage(page, {
      '/api/mounts/apps/index.json': [{ app: 'sa004', branch: 'main', screens: ['Home'] }],
    })
    await showCanvasPage(page, [frame], '?frame=home', {
      pages: [{ id: 'main', name: 'Main', mount }],
    })
    await page.waitForFunction(() => window.canvasPageHarness.selectedFrameId() === 'home')
    const stageText = await page.$eval('.stage', (stage) => stage.textContent)
    expect(stageText?.includes('Earlier preview · branch unknown')).toBe(showsUnknown)
  })

  it.each([
    ['merged', 'Branch merged'],
    ['deleted', 'Branch deleted'],
  ])('keeps a %s page and its frame reachable', async (status, label) => {
    const page = await pages.open()
    await page.setViewport({ width: 1440, height: 844 })
    const frame = {
      ...canvasFrame({ id: 'old-home', name: 'Home', x: 30, y: 20, width: 390, height: 844 }),
      html: mountMarkerHtml('/api/mounts/apps/sa004/old/?screen=Home'),
      pageId: 'old',
    }
    if (status === 'merged') {
      page.on('request', (request) => {
        if (new URL(request.url()).pathname !== '/api/frames/old-home/mount-picture') return
        const png = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWNwCU1zCU1jgFAAG2oD/ST9ke8AAAAASUVORK5CYII=',
          'base64',
        )
        void request.respond({ status: 200, contentType: 'image/png', body: png })
      })
    }
    await prepareCanvasPage(page, {
      '/api/canvases/c/github/branch-history': { pages: { old: status } },
    })
    const search = status === 'merged' ? '?frame=old-home&view=390.en' : '?frame=old-home'
    await showCanvasPage(page, [frame], search, {
      pages: [{ id: 'old', name: 'Old', mount: { kind: 'branch', app: 'sa004', branch: 'old' } }],
    })
    await page.waitForFunction(
      (text) => document.querySelector('[data-page-id="old"]')?.textContent?.includes(text),
      { timeout: 5000 },
      label,
    )
    expect(await page.$eval('.stage', (stage) => stage.textContent)).not.toContain('Earlier preview · branch unknown')
    const preview = status === 'merged' ? 'Last stored preview' : 'No stored preview available'
    await page.waitForFunction((label) => document.body.innerText.includes(label), { timeout: 8000 }, preview)
    if (status === 'merged') expect(await page.$('img[data-testid=mount-snapshot]')).not.toBeNull()
    expect(await page.evaluate(() => window.canvasPageHarness.frames())).toContainEqual({
      id: 'old-home',
      x: 30,
      width: 390,
    })
  })

  it.each([undefined, 'release/original'])(
    'keeps the linked comment and shows recorded provenance (%s)',
    async (branch) => {
      const page = await pages.open()
      await page.setViewport({ width: 1440, height: 844 })
      const frame = {
        ...canvasFrame({ id: 'old-home', name: 'Home', x: 30, y: 20, width: 390, height: 844 }),
        html: mountMarkerHtml('/api/mounts/apps/sa004/current/?screen=Home'),
      }
      const comment: ElementComment = {
        id: 'old-note',
        canvasId: 'c',
        frameId: frame.id,
        x: 40,
        y: 20,
        snippet: '',
        from: 'Tester',
        text: 'Original pin',
        at: 1,
        ...(branch
          ? {
              sourceRef: {
                file: 'Home.kt',
                line: 1,
                composable: 'Home',
                nodeId: 'home',
                boundsPx: { left: 0, top: 0, right: 20, bottom: 20 },
                imageWidthPx: 390,
                imageHeightPx: 844,
                mountSource: { app: 'sa004', branch },
              },
            }
          : {}),
      }
      await prepareCanvasPage(page, { '/api/canvases/c/people': [] })
      await showCanvasPage(page, [frame], '?frame=old-home&comment=old-note', {}, [comment])
      await page.waitForFunction(() => window.canvasPageHarness.selectedFrameId() === 'old-home')
      const label = branch ? 'Earlier preview · SA004 / release/original' : 'Branch unknown'
      await page.waitForFunction(
        (text) => {
          const thread = document.querySelector('[data-comment-popover]')?.textContent
          return thread?.includes(text) && thread.includes('Original pin')
        },
        { timeout: 5000 },
        label,
      )
      expect(
        await page.$eval(
          '[title^="Tester: Original pin"]',
          (pin) => `${(pin as HTMLElement).style.left} ${(pin as HTMLElement).style.top}`,
        ),
      ).toBe('40px 20px')
      expect(await page.evaluate(() => window.canvasPageHarness.frames())).toContainEqual({
        id: 'old-home',
        x: 30,
        width: 390,
      })
    },
  )
})
