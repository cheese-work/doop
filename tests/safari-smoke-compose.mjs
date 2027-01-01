/* global console, document, window */
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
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

export async function checkComposePaint({ browser, canvasUrl, composeFrameId, composeAssets, clickVisible }) {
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
  const ready = () =>
    browser.read(
      (selector) => document.querySelector(selector)?.contentDocument?.body?.dataset.composeClicks === '0',
      iframe,
    )
  await until('Compose layout in mounted screen', ready, 60_000).catch(async (error) => {
    const frame = await browser.read((selector) => {
      const doc = document.querySelector(selector)?.contentDocument
      return doc ? { title: doc.title, canvases: doc.querySelectorAll('canvas').length, state: doc.readyState } : null
    }, iframe)
    throw new Error(`${error.message}: ${JSON.stringify({ frame, assets: [...composeAssets] })}`, { cause: error })
  })

  async function expectBufferColor(expected, tolerance) {
    let pixel
    await until(
      `Compose WebGL buffer has RGB ${expected.join(',')}`,
      async () => {
        pixel = await browser.read(
          (selector) => document.querySelector(selector)?.contentWindow?.readComposeCenterPixel?.() ?? null,
          iframe,
        )
        return pixel?.[3] === 255 && matches(pixel, expected, tolerance)
      },
      20_000,
    ).catch((error) => {
      throw new Error(`${error.message}: last pixel ${JSON.stringify(pixel)}`, { cause: error })
    })
    console.log(`Compose WebGL buffer pixel: ${pixel.join(',')}`)
  }

  await browser.press('h')
  await expectBufferColor([233, 167, 57], 4)
  await clickVisible(iframe)
  await until('Compose receives pointer click', () =>
    browser.read(
      (selector) => document.querySelector(selector)?.contentDocument?.body?.dataset.composeClicks === '1',
      iframe,
    ),
  )
  // The Compose clickable applies a hover overlay after the pointer arrives.
  await expectBufferColor([92, 211, 171], 24)
  console.log('PASS: mounted Compose draws and responds to a browser click at 100% zoom (on-screen paint not proven)')
}
