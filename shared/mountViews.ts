/** A mounted view in a page link names its width in dp, locale, and optional text size percent. */
export const MOUNT_VIEW = /^[1-9]\d{2,3}\.[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}(?:\.(?:[5-9]\d|[12]\d{2}|300))?$/i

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
