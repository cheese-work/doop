/* Exception capture + web vitals are compiled into our bundle (instead of
   posthog-js lazy-loading them from PostHog's CDN at runtime), and the
   no-external build guarantees nothing else is remotely loaded. Combined with
   the same-origin /relay proxy this makes analytics first-party end to end.

   Private content does not leave the browser (RC-557): no session replay, no
   autocapture, no person properties, and every event passes sanitizeEvent. */
import 'posthog-js/dist/exception-autocapture'
import 'posthog-js/dist/web-vitals'
/* Conversations (customer support widget): also a lazy-loaded extension, so
   it must be compiled in or the no-external build can never show it. */
import 'posthog-js/dist/conversations'
import posthog from 'posthog-js/dist/module.no-external'
import { sanitizeEvent } from './analyticsFilter'
import { desktopPlatform, isDesktopShell, shellVersion } from './shell'
import { API_FAILURE_EVENT, onApiFailure } from './apiFailures'

const key = import.meta.env.VITE_POSTHOG_KEY
/* Default to the same-origin relay (server/index.ts); VITE_POSTHOG_HOST is an
   escape hatch for pointing elsewhere, e.g. straight at PostHog in a dev
   setup without the API server. */
const host = import.meta.env.VITE_POSTHOG_HOST || (typeof location === 'undefined' ? '' : `${location.origin}/relay`)

/* Both keys are inlined at build time, so a build that never saw them ships an
   app with analytics silently off. Warn rather than throw: a missing key must
   not white-screen a fresh clone that hasn't copied .env.example yet. */
if (!key) {
  console.warn('VITE_POSTHOG_KEY is unset — PostHog is disabled and no events will be sent.')
} else {
  posthog.init(key, {
    api_host: host,
    /* api_host is our relay; links out to the PostHog app must not be */
    ui_host: 'https://us.posthog.com',
    capture_pageview: 'history_change',
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    },
    /* replay records what is on screen and what is typed; the others read
       element text */
    disable_session_recording: true,
    autocapture: false,
    rageclick: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    disable_surveys: true,
    /* /flags carries person properties and URLs past before_send; the app
       reads no flags. Not advanced_disable_flags: that also stops the remote
       config, without which the support widget never mounts */
    advanced_disable_feature_flags: true,
    save_referrer: false,
    save_campaign_params: false,
    before_send: sanitizeEvent,
    defaults: '2026-05-30',
  })
  /* a browser that identified before RC-557 still stores its email and name,
     which the support widget would read */
  posthog.resetPersonPropertiesForFlags()
  keepPageAddressOutOfSupport()

  /* An API call the server failed (src/lib/apiFailures.ts): callers catch it and show a notice,
     so this event is the only trace of it. */
  onApiFailure((failure) => posthog.capture(API_FAILURE_EVENT, { ...failure }))

  /* The desktop shell marks every page it loads (src/lib/shell.ts). Register
     the shell version and platform as super properties so every event and
     recording from the shell is segmentable in PostHog. The webview's
     storage is isolated from the user's browsers, so the flag can never
     leak onto ordinary web sessions. */
  if (isDesktopShell()) {
    posthog.register({
      desktop_app: true,
      desktop_app_version: shellVersion(),
      desktop_app_platform: desktopPlatform(),
    })
  }
}

/* The support widget sends its own requests, past before_send, with the page
   address on them. What a person types into it is theirs to send; the address,
   which can hold an invite or reset token, is not (RC-557). */
function keepPageAddressOutOfSupport() {
  const send = posthog._send_request.bind(posthog)
  posthog._send_request = (options) => {
    const data = options.data as Record<string, unknown> | undefined
    if (data) {
      delete data.session_context
      for (const field of ['current_url', 'request_url']) if (field in data) data[field] = location.origin
    }
    send(options)
  }
}

/** An error the page caught and contained (an error boundary). React never
 *  lets a caught render error reach `window.onerror`, so the exception
 *  autocapture above would not see it. */
export function captureCaughtError(error: Error, properties: Record<string, unknown>) {
  if (key) posthog.captureException(error, properties)
}

/** An admin viewing as another user. Their navigation must not be written to
 *  the customer's PostHog profile. */
export function suspendAnalyticsWhileImpersonating() {
  if (!key) return
  posthog.reset() // subsequent events are anonymous, not the customer's
}

/* The Support widget (PostHog Conversations, switched on in the project
   settings for doop.design) floats in the bottom-right corner, where it sits
   on the editor's zoom bar and the prompt bar. It is for the pages around the
   editor, not the canvas itself. The SDK renders it only after the remote
   config arrives, and hide() before that is a no-op, so the wish is kept and
   re-applied the moment the widget's container is mounted. */
const WIDGET_CONTAINER_ID = 'ph-conversations-widget-container'
let supportWidgetWanted = true
let supportWidgetObserver: MutationObserver | null = null
let cancelSupportChat: (() => void) | null = null

const applySupportWidget = () => {
  if (!key || !posthog.conversations?.isAvailable()) return
  if (supportWidgetWanted || cancelSupportChat) posthog.conversations.show()
  else posthog.conversations.hide()
}

export function setSupportWidgetVisible(visible: boolean) {
  cancelSupportChat?.()
  supportWidgetWanted = visible
  applySupportWidget()
  if (!key || supportWidgetObserver || typeof MutationObserver === 'undefined') return
  supportWidgetObserver = new MutationObserver((mutations) => {
    if (supportWidgetWanted || cancelSupportChat) return
    const mounted = mutations.some((m) =>
      Array.from(m.addedNodes).some((n) => n instanceof Element && n.id === WIDGET_CONTAINER_ID),
    )
    if (mounted) applySupportWidget()
  })
  supportWidgetObserver.observe(document.body, { childList: true })
}

/* "Contact support" from the editor: show the widget and open its chat
   panel. The SDK has no open(): show() restores the saved panel state, so
   click the launcher if it mounts closed. On a canvas
   the bubble is otherwise hidden, so when the person closes the panel (the
   launcher returns) the widget goes back out of the way. */
const LAUNCHER = `#${WIDGET_CONTAINER_ID} button[aria-label^="Open chat"]`
const CLOSE_CHAT = `#${WIDGET_CONTAINER_ID} button[aria-label="Close"]`
export function openSupportChat() {
  if (!key || !posthog.conversations?.isAvailable()) return false
  if (cancelSupportChat) return true
  let frame = 0
  let closed: MutationObserver | null = null
  // Override the canvas's mount observer before show() adds the widget.
  cancelSupportChat = () => {
    cancelAnimationFrame(frame)
    closed?.disconnect()
    cancelSupportChat = null
  }
  const finish = () => {
    cancelSupportChat?.()
    applySupportWidget()
  }
  const started = Date.now()
  const open = () => {
    const launcher = document.querySelector<HTMLButtonElement>(LAUNCHER)
    if (!launcher && !document.querySelector(CLOSE_CHAT)) {
      if (Date.now() - started < 3000) frame = requestAnimationFrame(open)
      else finish()
      return
    }
    launcher?.click()
    const container = document.getElementById(WIDGET_CONTAINER_ID)
    if (!container) {
      finish()
      return
    }
    closed = new MutationObserver(() => {
      if (!document.querySelector(LAUNCHER)) return
      finish()
    })
    closed.observe(container, { childList: true, subtree: true })
  }
  posthog.conversations.show()
  frame = requestAnimationFrame(open)
  return true
}

export { posthog }
