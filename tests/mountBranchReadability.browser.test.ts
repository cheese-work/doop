import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mountMarkerHtml } from '../shared/mountApps'
import { findBrowserPath } from '../server/screenshot'
import { pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

const fixture = process.env.MOUNT_BRANCH_FIXTURE
  ? (JSON.parse(readFileSync(process.env.MOUNT_BRANCH_FIXTURE, 'utf8')) as {
      name: string
      recent: string
      older: string
    })
  : {
      name: 'tevo-studio · SA004 VPN (Mobile Compose)',
      recent: 'android-rc-279-sa004-preview',
      older: 'agent-claude-rc-437-android-gradle',
    }
const { name, recent, older } = fixture
const current = 'release-1.2.1'
const unbuilt = 'agent/devpool/0dfb8f54bcf5'
const sha = '1c76afb'.padEnd(40, '0')
const mount = (branch: string) => mountMarkerHtml(`/api/mounts/apps/sa004/${branch}/?screen=Home`)
const trigger = '[data-testid="mount-branch-trigger"]'
const choices = '[data-testid="mount-branch-choices"]'
const target = `[data-testid="mount-branch-option-${recent}"]`

describe.skipIf(!findBrowserPath())('SA004 branch bar', () => {
  const pages = pagePerTest()

  it.each([1440, 390])('keeps the title and built choices readable at %i px', async (width) => {
    const page = await pages.open()
    await page.setViewport({ width, height: width === 390 ? 844 : 900 })
    const frame = {
      ...canvasFrame({ id: 'home', name: 'Home', x: 0, y: 0, width: 411, height: 826 }),
      html: mount(current),
    }
    await openCanvasPage(
      page,
      [frame],
      '',
      { name },
      {
        '/api/mounts/apps/index.json': [older, recent, current].map((branch, i) => ({
          app: 'sa004',
          branch,
          updatedAt: `2026-12-${28 + i}T00:00:00Z`,
          screens: ['Home'],
          sha,
        })),
        '/api/canvases/c/github/build-choices': {
          choices: {
            repo: 'tevo-studio/sa004-vpn',
            branch: current,
            builderConnected: false,
            branches: [older, recent, current, unbuilt].map((name) => ({ name, sha })),
            pulls: [{ branch: recent, title: 'Preview SA004', number: 279, sha }],
          },
        },
        '/api/frames/home': { ...frame, html: mount(recent), updatedAt: 1 },
      },
    )
    await page.keyboard.press('Escape')
    await page.waitForSelector(trigger, { visible: true })
    await page.evaluate(() => {
      window.canvasPageHarness.setMountSnapshot('home', '/fixtures/checker.png')
    })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const started = performance.now()
    await page.click(trigger)
    await page.waitForSelector(target, { visible: true })
    const openMs = performance.now() - started
    if (process.env.MOUNT_BRANCH_CAPTURE) {
      await page.screenshot({ path: `${process.env.MOUNT_BRANCH_CAPTURE}-${width}.png` })
    }
    const open = await page.$eval(
      choices,
      (el, name) => {
        const bar = el.closest('[data-slot="top-bar"]')!
        const field = [...bar.querySelectorAll('input')].find((input) => input.value === name)!
        const text = document.createRange()
        text.selectNodeContents(field.previousElementSibling!)
        const style = getComputedStyle(field)
        const contentWidth = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        const tabBounds = [...el.querySelectorAll('button')]
          .filter((button) => button.getClientRects().length)
          .map((button) => {
            const rect = button.getBoundingClientRect()
            const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
            return (
              rect.left >= 0 && rect.right <= innerWidth && (button.contains(hit) || (button.disabled && hit === el))
            )
          })
        return {
          titleGap: contentWidth - text.getBoundingClientRect().width,
          optionsFit: el.scrollWidth <= el.clientWidth && tabBounds.every(Boolean),
          visible: el.textContent,
          first: el.querySelector('button')?.textContent,
          hover: [...bar.querySelectorAll('[data-mount-branch-control] [title]')]
            .map((el) => el.getAttribute('title'))
            .join(' '),
          outputs: [...document.querySelectorAll('output')].map((el) => el.textContent).join(' '),
        }
      },
      name,
    )
    // clientWidth rounds to a whole CSS pixel, while the text range is fractional.
    expect.soft(open.titleGap, 'canvas title fits').toBeGreaterThan(-1)
    expect.soft(open.optionsFit, 'every tab is visible and clickable').toBe(true)
    expect.soft(open.first).toBe('Bản 1.2.1')
    expect.soft(open.visible).toContain('Preview SA004')
    for (const raw of [current, recent, older, unbuilt, 'not built', '1c76afb']) {
      expect.soft(open.visible).not.toContain(raw)
      expect.soft(open.hover).not.toContain(raw)
    }
    expect.soft(open.outputs).not.toContain('1/1 previews available')
    const pickStarted = performance.now()
    await page.click(target)
    await page.waitForFunction((branch) => window.canvasPageHarness.frameHtml('home').includes(branch), {}, recent)
    if (process.env.MOUNT_BRANCH_CAPTURE) {
      const seconds = ((openMs + performance.now() - pickStarted) / 1000).toFixed(2)
      writeFileSync(
        `${process.env.MOUNT_BRANCH_CAPTURE}-${width}.txt`,
        `2 clicks, ${seconds}s
`,
      )
    }
    await page.click(trigger)
    const details = '[data-mount-branch-details]'
    await page.locator('::-p-text(Details)').click()
    const search = `${details} input`
    await page.waitForSelector(search, { visible: true })
    expect(await page.$eval(details, (el) => el.textContent)).toContain(sha)
    await page.type(search, unbuilt)
    await page.waitForFunction(
      (selector, name) => document.querySelector(selector)?.textContent?.includes(`${name} · This branch isn’t ready.`),
      {},
      details,
      unbuilt,
    )
    expect(await page.$(`${choices} button`)).toBeNull()
  })
})
