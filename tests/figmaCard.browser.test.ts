import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { browserRig, pagePerTest } from './browser'
import { prepareCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('Figma connection recovery', () => {
  const pages = pagePerTest()

  it.each([
    { width: 1440, expired: true, refused: false, message: 'Your stored Figma token expired.' },
    { width: 390, expired: false, refused: true, message: 'Figma refused your stored token.' },
  ])(
    'offers token replacement at $width px',
    async ({ width, expired, refused, message }) => {
      const page = await pages.open()
      await page.setViewport({ width, height: 820 })
      await page.evaluateOnNewDocument(() => history.replaceState(null, '', '/integrations'))
      await prepareCanvasPage(page, {
        '/api/canvases': [],
        '/api/automations': [],
        '/api/integrations': { meta: { connected: false }, figma: { connected: true, expired, refused } },
      })
      await page.goto(browserRig().fixtureOrigin + '/index.html')
      const form = 'form:has(input[aria-label="Figma personal access token"])'
      await page.waitForSelector(form, { visible: true })
      expect(await page.$eval(`${form} [role="alert"]`, (node) => node.textContent)).toContain(message)
      expect(await page.$eval(`${form} button[type="submit"]`, (node) => node.textContent)).toBe('Replace token')
    },
    30_000,
  )
})
