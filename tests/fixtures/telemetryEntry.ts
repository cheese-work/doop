/* The page tests/telemetryPrivacy.browser.test.ts loads: the app's real PostHog
   setup, fed private content through every door it has. */
import { captureCaughtError, posthog } from '../../src/lib/posthog'

const email = 'sentinel-email@private.example'

Object.assign(window, { posthog })

history.pushState({}, '', '/c/sentinel-url?invite=sentinel-url')
document.title = 'sentinel-canvas-name'
document.body.innerHTML = `
  <button id="canvas">sentinel-canvas-name</button>
  <input id="typed" />
  <iframe srcdoc="<p>sentinel-frame-text</p>"></iframe>`

posthog.identify('user-1', { email, name: 'sentinel-person' })
posthog.capture('canvas_renamed', { source: 'home', name: 'sentinel-canvas-name', $set: { email } })
posthog.capture('sentinel-event-name')
captureCaughtError(new Error('sentinel-frame-text'), { component_stack: 'sentinel-canvas-name' })
setTimeout(() => {
  throw new Error('sentinel-typed-text')
})
