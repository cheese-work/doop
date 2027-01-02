import { MOUNT_VIEW } from './mountViewId.ts'

export type MountView = { id: string; width: number; locale: string; textSize: number }

export function parseMountViews(raw: unknown): MountView[] {
  if (!Array.isArray(raw)) return []
  const views = new Map<string, MountView>()
  for (const id of raw) {
    if (typeof id !== 'string' || !MOUNT_VIEW.test(id)) continue
    const [width, locale, textSize = '100'] = id.split('.')
    const dp = Number(width)
    if (dp >= 600) continue
    views.set(id, { id, width: dp, locale: locale!, textSize: Number(textSize) })
  }
  return [...views.values()]
}
