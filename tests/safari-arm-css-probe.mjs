/* global console, document, getComputedStyle, process */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { capturePaintControl } from './safari-smoke-compose.mjs'
import { safari } from './safari-smoke-driver.mjs'

const run = promisify(execFile)
const directory = process.argv[2]
await mkdir(directory, { recursive: true })
const server = createServer((_, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
    <style>
      body { margin: 0; background: white }
      button { position: fixed; inset: 50% auto auto 50%; transform: translate(-50%, -50%);
               border: 0; width: 96px; height: 96px; background: rgb(34, 168, 110) }
      button[data-clicked] { background: rgb(151, 40, 193) }
    </style>
    <button aria-label="Change color"></button>
    <script>document.querySelector('button').onclick = (event) => { event.target.dataset.clicked = '' }</script>`)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  browser = await safari()
  await browser.open(`http://127.0.0.1:${server.address().port}/`)
  const before = await capture('before', [34, 168, 110])
  await browser.click('button')
  const after = await capture('after', [151, 40, 193])
  assert(before && after, 'Safari viewport must show the CSS swatch in both states')
} finally {
  server.close()
  await browser?.close()
}

async function capture(label, expected) {
  const computed = await browser.read(() => getComputedStyle(document.querySelector('button')).backgroundColor)
  console.log(`CSS control ${label}, computed background: ${computed}`)
  assert.equal(computed, `rgb(${expected.join(', ')})`)
  const pixel = await capturePaintControl(browser, directory, `viewport-${label}`, expected)
  await run('/usr/sbin/screencapture', ['-x', '-m', '-t', 'png', join(directory, `display-${label}.png`)], {
    timeout: 5_000,
  })
  return pixel && expected.every((channel, index) => Math.abs(channel - pixel[index]) <= 4)
}
