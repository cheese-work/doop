import {
  EMAIL_CHANGE_PARAM,
  EMAIL_CHANGE_REFUSALS,
  VERIFY_EMAIL_PATH,
  type EmailChangeStep,
} from '../../shared/emailChange'
import { safeRelativeTarget } from './safeTarget'
import type { PlainMessageKey, Translate } from './i18n'

/* Where an email-change link lands (shared/emailChange.ts): Settings → Your
   account signed in, the sign-in form signed out. Both read it from here. */

/** How far the change got, or why its link did not work. */
export type EmailChangeLanding = { step: EmailChangeStep; error: string | null }

export function readEmailChangeLanding(search: string): EmailChangeLanding | null {
  const params = new URLSearchParams(search)
  const step = params.get(EMAIL_CHANGE_PARAM)
  if (step !== 'confirmed' && step !== 'done') return null
  return { step, error: params.get('error') }
}

/** Whether the sign-in page holds a change's link until someone signs in:
 *  the server sends a signed-out link there with `redirect_to` set to it. */
export function emailChangeAwaitsSignIn(search: string): boolean {
  const target = safeRelativeTarget(new URLSearchParams(search).get('redirect_to'))
  return target?.startsWith(`${VERIFY_EMAIL_PATH}?`) ?? false
}

/** `search` without the landing's own parameters, keeping the rest (`?pane=`). */
export function withoutEmailChangeLanding(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(EMAIL_CHANGE_PARAM)
  params.delete('error')
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

/* better-auth's codes for a link that did not work, and ours */
const LINK_FAILURES: Record<string, PlainMessageKey> = {
  TOKEN_EXPIRED: 'account.emailChangeLinkExpired',
  INVALID_USER: 'account.emailChangeOtherAccount',
  [EMAIL_CHANGE_REFUSALS.inUse]: 'account.emailChangeTakenSince',
  [EMAIL_CHANGE_REFUSALS.viewingAs]: 'account.emailChangeViewingAs',
}

export function landingMessage(landing: EmailChangeLanding): { key: PlainMessageKey; failed: boolean } {
  if (landing.error)
    return {
      key:
        (Object.hasOwn(LINK_FAILURES, landing.error) && LINK_FAILURES[landing.error]) || 'account.emailChangeLinkUsed',
      failed: true,
    }
  return { key: landing.step === 'done' ? 'account.emailChangeDone' : 'account.emailChangeConfirmed', failed: false }
}

/* why the server refused to start a change */
const REFUSALS: Record<string, PlainMessageKey> = {
  [EMAIL_CHANGE_REFUSALS.unavailable]: 'account.emailChangeNeedsMail',
  [EMAIL_CHANGE_REFUSALS.passwordRequired]: 'account.emailFromProvider',
  [EMAIL_CHANGE_REFUSALS.notVerified]: 'account.emailChangeVerifyFirst',
  [EMAIL_CHANGE_REFUSALS.invalidPassword]: 'account.emailChangeWrongPassword',
  [EMAIL_CHANGE_REFUSALS.sameEmail]: 'account.emailChangeSame',
  [EMAIL_CHANGE_REFUSALS.inUse]: 'account.emailChangeInUse',
}

function field(error: unknown, name: string): unknown {
  return error && typeof error === 'object' ? (error as Record<string, unknown>)[name] : undefined
}

/** The refusal in the reader's language, or null for one the app does not
 *  know (a rate limit, a malformed address), which shows the server's words. */
export function refusalText(t: Translate, error: unknown): string | null {
  const code = field(error, 'code')
  if (typeof code !== 'string') return null
  if (code === EMAIL_CHANGE_REFUSALS.domainRestricted) {
    const domains = field(error, 'domains')
    if (!Array.isArray(domains)) return null
    return t('account.emailChangeDomain', { domains: domains.join(', ') })
  }
  return Object.hasOwn(REFUSALS, code) ? t(REFUSALS[code]!) : null
}
