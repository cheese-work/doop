/* global console, document, window */
import { execFile } from 'node:child_process'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { until } from './safari-smoke-driver.mjs'

const run = promisify(execFile)

async function pixelAt(image, pointX, pointY, sourceWidth, sourceHeight) {
  const { width, height } = await sharp(image).metadata()
  const x = Math.floor((pointX * width) / sourceWidth)
  const y = Math.floor((pointY * height) / sourceHeight)
  if (x < 0 || x >= width || y < 0 || y >= height) return null
  const pixel = await sharp(image)
    .extract({ left: x, top: y, width: 1, height: 1 })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer()
  return [...pixel]
}

function matches(pixel, expected, tolerance) {
  return pixel && expected.every((channel, index) => Math.abs(channel - pixel[index]) <= tolerance)
}

export async function capturePaintControl(browser, directory, name, expected, captureDisplay = false) {
  const size = await browser.read(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    displayX: window.screenX + window.innerWidth / 2,
    displayY: window.screenY + window.outerHeight - window.innerHeight / 2,
    displayWidth: window.screen.width,
    displayHeight: window.screen.height,
  }))
  let screenshot
  let pixel
  await until(
    name,
    async () => {
      screenshot = await browser.screenshot()
      pixel = await pixelAt(screenshot, size.width / 2, size.height / 2, size.width, size.height)
      return matches(pixel, expected, 4)
    },
    5_000,
  ).catch((error) => {
    if (!screenshot) throw error
  })
  await writeFile(join(directory, `${name}.png`), screenshot)
  let displayPixel
  if (captureDisplay) {
    const displayPath = join(directory, `${name}-display.png`)
    try {
      await run('/usr/sbin/screencapture', ['-x', '-m', '-t', 'png', displayPath], { timeout: 5_000 })
      displayPixel = await pixelAt(displayPath, size.displayX, size.displayY, size.displayWidth, size.displayHeight)
    } catch (error) {
      console.log(`Could not capture display for ${name}: ${error.message}`)
    }
  }
  console.log(`Paint control ${name}: ${JSON.stringify({ pixel, displayPixel, expected })}`)
}

export async function checkComposePaint({
  browser,
  canvasUrl,
  composeFrameId,
  composeAssets,
  clickVisible,
  displayPath,
  diagnosticsDir,
}) {
  await browser.open(canvasUrl)
  await clickVisible('[data-frame-title]')
  // At 1024px the open Inspector can cover the middle of the mounted screen.
  await clickVisible('[data-panels-menu]')
  await clickVisible('[data-panel-focus-compose]:not([data-disabled])')
  // Use the design size to keep browser zoom and compositor scaling out of this check.
  const zoom = 'button[aria-label="Zoom level"]'
  await until('focused canvas controls settled', () =>
    browser.read((selector) => {
      const toolbar = document.querySelector(selector)?.closest('[role="toolbar"]')
      return (
        toolbar &&
        !document.querySelector('[data-panel-focus-compose]') &&
        toolbar.getAnimations().every((animation) => animation.playState !== 'running')
      )
    }, zoom),
  )
  // Let the driver locate the control after the fit moves the toolbar.
  await browser.click(zoom)
  await until('100% zoom preset', () =>
    browser.read(() => {
      const preset = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
        item.textContent.trim().startsWith('Zoom to 100%'),
      )
      if (!preset) return false
      preset.dataset.safariSmokeZoom = ''
      return true
    }),
  )
  await clickVisible('[data-safari-smoke-zoom]')
  await until('design-size canvas', () =>
    browser.read((selector) => document.querySelector(selector)?.textContent.trim() === '100%', zoom),
  )
  const iframe = `iframe[data-mount-frame="${composeFrameId}"]`
  const position = () =>
    browser.read((selector) => {
      const frame = document.querySelector(selector)
      const clicks = frame?.contentDocument?.body?.dataset.composeClicks
      if (clicks === undefined) return null
      const rect = frame.getBoundingClientRect()
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        displayX: window.screenX + rect.left + rect.width / 2,
        displayY: window.screenY + (window.outerHeight - window.innerHeight) + rect.top + rect.height / 2,
        displayWidth: window.screen.width,
        displayHeight: window.screen.height,
      }
    }, iframe)
  await until('Compose layout in mounted screen', position, 60_000).catch(async (error) => {
    const frame = await browser.read((selector) => {
      const doc = document.querySelector(selector)?.contentDocument
      return doc ? { title: doc.title, canvases: doc.querySelectorAll('canvas').length, state: doc.readyState } : null
    }, iframe)
    throw new Error(`${error.message}: ${JSON.stringify({ frame, assets: [...composeAssets] })}`, { cause: error })
  })

  async function paintedColor(expected, tolerance) {
    let lastSample
    let lastScreenshot
    return until(
      `Compose paints RGB ${expected.join(',')}`,
      async () => {
        const point = await position()
        if (!point) return false
        const screenshot = await browser.screenshot()
        lastScreenshot = screenshot
        const viewportPixel = await pixelAt(screenshot, point.x, point.y, point.viewportWidth, point.viewportHeight)
        if (matches(viewportPixel, expected, tolerance)) {
          console.log(`Compose color verified in viewport screenshot: ${viewportPixel.join(',')}`)
          return true
        }

        // SafariDriver can omit the WebGL layer. Sample the macOS screen compositor
        // at the same mounted point when its viewport screenshot misses it.
        let displayPixel
        let displayError
        if (displayPath) {
          try {
            await run('/usr/sbin/screencapture', ['-x', '-m', '-t', 'png', displayPath], { timeout: 5_000 })
            displayPixel = await pixelAt(
              displayPath,
              point.displayX,
              point.displayY,
              point.displayWidth,
              point.displayHeight,
            )
          } catch (error) {
            displayError = error.message
          }
          if (matches(displayPixel, expected, tolerance)) {
            console.log(`Compose color verified on macOS display: ${displayPixel.join(',')}`)
            return true
          }
        }
        lastSample = { point, viewportPixel, displayPixel, displayError }
        return false
      },
      20_000,
    ).catch(async (error) => {
      if (diagnosticsDir && lastScreenshot) {
        try {
          await mkdir(diagnosticsDir, { recursive: true })
          await writeFile(join(diagnosticsDir, 'viewport.png'), lastScreenshot)
          if (lastSample?.displayPixel) await copyFile(displayPath, join(diagnosticsDir, 'display.png'))
        } catch (captureError) {
          console.log(`Could not save Compose paint diagnostics: ${captureError.message}`)
        }
      }
      const surface = await browser.read((selector) => {
        const frame = document.querySelector(selector)
        const rect = frame?.getBoundingClientRect()
        const art = frame?.contentWindow?.composePaintCanvas
        const viewport = frame?.closest('[data-testid="neutral-mount-viewport"]')
        const loading = viewport?.parentElement?.querySelector('[data-testid="mount-loading"]')
        const snapshot = frame
          ?.closest('[data-testid="mount-surface"]')
          ?.querySelector('[data-testid="mount-snapshot"]')
        function visibility(element) {
          if (!element) return null
          const { visibility, opacity, display } = element.ownerDocument.defaultView.getComputedStyle(element)
          return { visibility, opacity, display }
        }
        const layers = rect
          ? document
              .elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
              .slice(0, 5)
              .map((element) => element.getAttribute('data-testid') ?? element.getAttribute('class') ?? element.tagName)
          : []
        return {
          layers,
          loading: visibility(loading),
          snapshot: visibility(snapshot),
          frame: rect?.toJSON(),
          frameStyle: visibility(frame),
          art: art && {
            connected: art.isConnected,
            bounds: art.getBoundingClientRect().toJSON(),
            backingSize: [art.width, art.height],
            style: visibility(art),
          },
        }
      }, iframe)
      throw new Error(`${error.message}: ${JSON.stringify({ ...lastSample, surface, assets: [...composeAssets] })}`, {
        cause: error,
      })
    })
  }

  await browser.press('h')
  let paintError
  try {
    await paintedColor([233, 167, 57], 4)
  } catch (error) {
    paintError = error
  }

  try {
    await clickVisible(iframe)
    await until('Compose receives pointer click', () =>
      browser.read(
        (selector) => document.querySelector(selector)?.contentDocument?.body?.dataset.composeClicks === '1',
        iframe,
      ),
    )
    console.log('PASS: mounted Compose receives a browser click at 100% zoom')
    if (paintError) throw paintError
    // The Compose clickable applies a hover overlay after the pointer arrives.
    await paintedColor([92, 211, 171], 24)
  } catch (error) {
    if (paintError && paintError !== error) console.log(paintError.message)
    throw error
  }
}
