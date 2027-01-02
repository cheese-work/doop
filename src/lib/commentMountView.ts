import { isSafeMountPath } from '../../shared/mountApps'
import { DEFAULT_MOUNT_VIEW } from '../../shared/commentMountView'
import { MOUNT_VIEW } from '../../shared/mountViewId'
import { setPageView } from './pageUrl'

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' })

export function languageName(locale: string) {
  try {
    return languageNames.of(locale) ?? locale
  } catch {
    return locale
  }
}

export function phoneName(width: number) {
  return width === 320 ? 'Small phone 320' : `Phone ${width}`
}

export function commentMountView(url: string | null | undefined): string | undefined {
  if (!isSafeMountPath(url)) return undefined
  const view = new URL(url, location.origin).searchParams.get('view')
  return view && MOUNT_VIEW.test(view) ? view : DEFAULT_MOUNT_VIEW
}

export function commentMountViewLabel(view: string): string {
  if (view === DEFAULT_MOUNT_VIEW) return 'Default preview'
  const [width, locale, textSize] = view.split('.')
  const label = `${phoneName(Number(width))} · ${languageName(locale!)}`
  return textSize && textSize !== '100' ? `${label} · ${textSize}%` : label
}

export function openCommentMountView(view: string) {
  setPageView(view === DEFAULT_MOUNT_VIEW ? null : view)
}
