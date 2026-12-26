import { beforeEach, describe, expect, it } from 'vitest'
import type { ElementHandle, Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, inMount, pagePerTest } from './browser'
import { prepareCanvasPage, showCanvasPage } from './canvasPageFixture'
import { clickMount, focus, journeyFrames, settled, watchPaint } from './mountOverview'

/* RC-447: another screen of the same build is shown by a page already warm (`host:setScreen`), not by a new one. */
describe.skipIf(!findBrowserPath())('RC-447 warm page reuse', () => {
  const pages = pagePerTest()
  let page: Page

  beforeEach(async () => {
    page = await pages.open()
    page.setDefaultTimeout(20_000)
    await page.setViewport({ width: 1440, height: 900 })
    await prepareCanvasPage(page)
  })

  const show = async (query: string, build: (screen: string) => string = () => '') => {
    await showCanvasPage(
      page,
      journeyFrames(25, (screen) =>
        fixtureUrl(`neutralMountPage.html?screen=${screen}&boot=300${query}${build(screen)}`),
      ),
    )
    await settled(page)
    await focus(page, 'Home', 0.5)
  }
  const open = async (id: string) => {
    await clickMount(page, id)
    await page.waitForFunction(
      (id) => window.canvasPageHarness.readyMounts().includes(id) && !!window.canvasPageHarness.mountNodes(id).length,
      {},
      id,
    )
  }
  const iframeOf = (id: string) => `[data-mount-surface="${id}"] iframe`
  const screenOf = (id: string) =>
    inMount(page, iframeOf(id), () => (window as unknown as { screenShown?: string }).screenShown)
  /* what the frame's page is: which document, and the screen it shows; asked inside it, as an isolated page must be */
  const shown = async (id: string) => {
    const win = await inMount(page, iframeOf(id), () => {
      const { pageLoadId, screenShown } = window as unknown as { pageLoadId?: number; screenShown?: string }
      return { page: pageLoadId, screen: screenShown }
    })
    if (!win) return null
    return { ...win, frame: await page.$eval(iframeOf(id), (el) => (el as HTMLElement).dataset.mountFrame) }
  }
  /* every mount iframe in the document, a parked one included */
  const allPages = () => page.$$eval('iframe[data-testid="neutral-extension-mount"]', (els) => els.length)

  it('shows the third screen in the page already warm, never holding more than 2', async () => {
    await show('&caps=setScreen')
    await open('Home')
    const first = (await shown('Home'))!
    await open('HomeConnecting')
    const second = (await shown('HomeConnecting'))!
    const [seen] = await Promise.all([watchPaint(page, 1_500), open('Onboarding')])
    const third = (await shown('Onboarding'))!
    expect([first.page, second.page]).toContain(third.page)
    expect(third).toMatchObject({ screen: 'Onboarding', frame: 'Onboarding' })
    expect(seen.blankSamples).toBe(0)
    expect(await allPages()).toBeLessThanOrEqual(2)
    /* and back again: the same two documents keep serving */
    await open('Home')
    expect([first.page, second.page]).toContain((await shown('Home'))!.page)
    expect((await shown('Home'))!.screen).toBe('Home')
  }, 60_000)

  it('reuses a page between screens of one build, never for a screen of another build', async () => {
    await show('&caps=setScreen', (screen) => `&v=${screen === 'Loading' ? 'new' : 'old'}`)
    await open('Home')
    const first = (await shown('Home'))!
    await open('HomeConnecting')
    const second = (await shown('HomeConnecting'))!
    await open('Onboarding')
    const third = (await shown('Onboarding'))!
    expect([first.page, second.page]).toContain(third.page)
    await open('Loading')
    expect([first.page, second.page, third.page]).not.toContain((await shown('Loading'))!.page)
    expect((await shown('Loading'))!.screen).toBe('Loading')
    expect(await allPages()).toBeLessThanOrEqual(2)
  }, 60_000)

  it('boots a new page for a build without setScreen', async () => {
    await show('')
    await open('Home')
    const first = (await shown('Home'))!
    await open('HomeConnecting')
    const second = (await shown('HomeConnecting'))!
    await open('Onboarding')
    expect([first.page, second.page]).not.toContain((await shown('Onboarding'))!.page)
    expect((await shown('Onboarding'))!.screen).toBe('Onboarding')
    expect(await allPages()).toBeLessThanOrEqual(2)
  }, 60_000)

  it('boots the screen itself when the warm page refuses to switch', async () => {
    await show('&caps=setScreen&refuse=Onboarding')
    await open('Home')
    await open('HomeConnecting')
    await open('Onboarding')
    await expect.poll(() => screenOf('Onboarding'), { timeout: 20_000 }).toBe('Onboarding')
  }, 60_000)

  it('boots the screen itself when the warm page draws no frame for it', async () => {
    await show('&caps=setScreen&undrawn=Onboarding')
    await open('Home')
    const first = (await shown('Home'))!
    await open('HomeConnecting')
    const second = (await shown('HomeConnecting'))!
    await open('Onboarding')
    await expect.poll(async () => (await shown('Onboarding'))?.page, { timeout: 5_000 }).toBeDefined()
    await expect
      .poll(async () => [first.page, second.page].includes((await shown('Onboarding'))?.page), { timeout: 5_000 })
      .toBe(false)
  }, 60_000)

  it('boots the screen itself when the warm page reloads while switching', async () => {
    await show('&caps=setScreen&reloadOn=Onboarding')
    await open('Home')
    await open('HomeConnecting')
    await open('Onboarding')
    await expect.poll(async () => (await shown('Onboarding'))?.screen, { timeout: 10_000 }).toBe('Onboarding')
    const visibility = () =>
      page.$eval('[data-mount-surface="Onboarding"] iframe', (el) => getComputedStyle(el).visibility)
    await expect.poll(visibility).toBe('visible')
  }, 60_000)

  /* headless evaluates media queries only when it draws a frame, which a screenshot makes it do */
  const setDpr = async (deviceScaleFactor: number) => {
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor })
    await page.screenshot()
  }
  const documents = async () => {
    const iframes = await page.$$('iframe[data-testid="neutral-extension-mount"]')
    return Promise.all(
      iframes.map(async (iframe) => {
        const frame = await (iframe as ElementHandle<HTMLIFrameElement>).contentFrame()
        return frame?.evaluate(() => (window as unknown as { pageLoadId?: number }).pageLoadId)
      }),
    )
  }

  it('never shows a screen in a page parked at another devicePixelRatio', async () => {
    await show('&caps=setScreen')
    await open('Home')
    const before = await documents()
    expect(before.length).toBe(2)
    await setDpr(2)
    /* every picture is taken again, each by a page the pool hands out */
    await new Promise((r) => setTimeout(r, 2_000))
    await settled(page, 45_000, ['picture', 'live'])
    await expect.poll(async () => (await documents()).filter((id) => before.includes(id))).toEqual([])
  }, 60_000)

  it('boots a taken page again on its own screen when devicePixelRatio changes', async () => {
    await show('&caps=setScreen')
    await open('Home')
    await open('HomeConnecting')
    await open('Onboarding')
    await page.$eval('[data-mount-surface="Onboarding"] iframe', (el) => {
      const loads: (string | null)[] = []
      Object.assign(window, { loads })
      el.addEventListener('load', () => {
        loads.push(new URL((el as HTMLIFrameElement).src).searchParams.get('screen'))
      })
    })
    await setDpr(2)
    const loads = () => page.evaluate(() => (window as unknown as { loads: string[] }).loads)
    await expect.poll(loads).not.toEqual([])
    await new Promise((r) => setTimeout(r, 1_000))
    expect(await loads()).toEqual(['Onboarding'])
  }, 60_000)

  it('an edit previewed on a screen is there again after its page served another', async () => {
    await show('&caps=setScreen')
    const title = () => inMount(page, iframeOf('Home'), () => document.getElementById('title')?.style.padding ?? null)
    await open('Home')
    await page.evaluate(() => window.canvasPageHarness.setProp('Home', 'title', 'padding', 31))
    await expect.poll(title).toBe('31px')
    await open('HomeConnecting')
    await open('Onboarding')
    await page.waitForFunction(() => !document.querySelector('[data-mount-surface="Home"] iframe'))
    await open('Home')
    await expect.poll(title).toBe('31px')
  }, 60_000)
})
