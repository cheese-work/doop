import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'

/* one browser context serves a file, so what a test stores would reach the next one: a split dragged in one test
   once decided what a later one measured. The two tests run in order, and the second is the check. */
describe.skipIf(!findBrowserPath())('a page per test', () => {
  const pages = pagePerTest()

  const open = async () => {
    const page = await pages.open()
    await page.goto(fixtureUrl('canvasPage.html'))
    return page
  }

  it('stores something', async () => {
    const page = await open()
    await page.evaluate(() => localStorage.setItem('left-behind', '1'))
  })

  it('does not see what the test before it stored', async () => {
    const page = await open()
    expect(await page.evaluate(() => localStorage.getItem('left-behind'))).toBeNull()
  })
})
