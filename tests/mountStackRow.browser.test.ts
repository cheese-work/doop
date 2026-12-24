import { describe, expect, it } from 'vitest'
import { fixtureUrl, pagePerTest } from './browser'

/* RC-477: the Modifiers list at the Inspector's narrowest width, 260px, with Cooper's long values.
   `?mods=cooper` in neutralMountPage.html holds them. */

type Harness = {
  mountHarness: {
    seed(frame: Record<string, unknown>): void
    state(): { mount?: { nodes?: unknown[]; selectedNode?: { stack?: { id: string; enabled: boolean }[] } } }
  }
}

describe('RC-477 modifier rows', { timeout: 120_000 }, () => {
  const pages = pagePerTest()

  async function openStack() {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 1100 })
    await page.goto(fixtureUrl('neutralMount.html'))
    await page.waitForFunction(() => 'mountHarness' in window)
    const url = `${fixtureUrl('neutralMountPage.html')}?mods=cooper`
    await page.evaluate((html) => {
      ;(window as unknown as Harness).mountHarness.seed({
        id: 'f1',
        name: 'Sample',
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        createdAt: 0,
        updatedAt: 0,
        html,
      })
    }, `<!doctype html><html><head><meta name="doop-extension-mount" content="${url}"></head><body></body></html>`)
    await page.waitForFunction(
      () => ((window as unknown as Harness).mountHarness.state().mount?.nodes?.length ?? 0) > 0,
    )
    const box = (await (await page.waitForSelector('[data-testid="neutral-extension-mount"]'))!.boundingBox())!
    await page.mouse.click(box.x + 60, box.y + 45)
    await page.waitForSelector('[data-testid="mount-stack-item-mod-size"]')
    return page
  }

  it('keeps every closed row on one line with its whole name showing', async () => {
    const page = await openStack()
    const width = await page.$eval('[data-testid="mount-inspector"]', (el) => el.getBoundingClientRect().width)
    expect(Math.round(width)).toBe(260)
    const rows = await page.$$eval('[data-testid^="mount-stack-item-"]', (items) =>
      items.map((item) => {
        const line = item.querySelector('[data-testid^="mount-stack-line-"]')!
        const chip = item.querySelector('[data-testid^="mount-stack-chip-"]')!
        const name = document.createRange()
        name.selectNodeContents(chip.firstChild!)
        const nameBox = name.getBoundingClientRect()
        return {
          name: chip.firstChild!.textContent,
          height: item.getBoundingClientRect().height,
          nameShows: nameBox.width > 0 && nameBox.right <= chip.getBoundingClientRect().right + 0.5,
          spills: line.scrollWidth > line.clientWidth,
        }
      }),
    )
    expect(rows.map((row) => row.name)).toEqual([
      'size',
      'shadow',
      'graphicsLayer',
      'background',
      'border',
      'clickable',
      'drawWithCache',
    ])
    for (const row of rows) expect(row, row.name!).toMatchObject({ height: 30, nameShows: true, spills: false })
  })

  it('hides, reorders and removes from the keyboard', async () => {
    const page = await openStack()
    const stack = () =>
      page.evaluate(() => (window as unknown as Harness).mountHarness.state().mount?.selectedNode?.stack ?? [])
    async function choose(id: string, action: string) {
      await page.focus(`[data-testid="mount-stack-actions-mod-${id}"]`)
      await page.keyboard.press('Enter')
      const item = `[data-testid="mount-stack-${action}-mod-${id}"]`
      // Radix moves focus a tick after the key, so wait for each move before the next press.
      await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem')
      for (let step = 0; step < 4; step++) {
        if (await page.$eval(item, (el) => el === document.activeElement)) break
        const before = await page.evaluateHandle(() => document.activeElement)
        await page.keyboard.press('ArrowDown')
        await page.waitForFunction((el) => document.activeElement !== el, {}, before)
      }
      expect(await page.$eval(item, (el) => el === document.activeElement)).toBe(true)
      await page.keyboard.press('Enter')
      await page.waitForSelector(item, { hidden: true })
    }

    await choose('shadow', 'toggle')
    await expect.poll(async () => (await stack())[1]?.enabled).toBe(false)
    await choose('shadow', 'move-up')
    await expect.poll(async () => (await stack())[0]?.id).toBe('mod-shadow')
    await choose('shadow', 'remove')
    await expect.poll(async () => (await stack()).map((item) => item.id)).not.toContain('mod-shadow')
  })
})
