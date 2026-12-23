/** Persisted Design | Code tab preference and same-scope scroll memory for the mount Inspector. */
export type MountInspectorTab = 'design' | 'code'
export const MOUNT_INSPECTOR_TAB_KEY = 'doop:mount-inspector-tab'
let scrollScope: string | null = null
let designScroll: { top: number; left: number } | null = null
let codeScroll: { key: string; top: number; left: number } | null = null
export function readMountInspectorTab(): MountInspectorTab {
  try {
    return localStorage.getItem(MOUNT_INSPECTOR_TAB_KEY) === 'code' ? 'code' : 'design'
  } catch {
    return 'design'
  }
}
export function writeMountInspectorTab(tab: MountInspectorTab): void {
  try {
    localStorage.setItem(MOUNT_INSPECTOR_TAB_KEY, tab)
  } catch {
    /* private mode */
  }
}
export function saveMountInspectorScroll(key: string, top: number, left: number): void {
  const sep = key.indexOf('|')
  if (sep > 0) scrollScope = key.slice(0, sep)
  if (key.slice(sep + 1) === 'design') designScroll = { top, left }
  else codeScroll = { key, top, left }
}
export function clearMountInspectorScroll(): void {
  scrollScope = designScroll = codeScroll = null
}
export const resetMountInspectorScrollForTests = clearMountInspectorScroll
export function syncCodeScroll(key: string | null): void {
  if (key && codeScroll && codeScroll.key !== key) codeScroll = null
}
/** Puts the saved place back on the pane and returns it, or null when there was none to restore. */
export function restoreMountInspectorScroll(
  root: HTMLElement | null,
  key: string | null,
  selector: string,
): { top: number; left: number } | null {
  if (!key) return null
  const sep = key.indexOf('|')
  const scope = sep > 0 ? key.slice(0, sep) : ''
  if (scope && scrollScope !== scope) {
    if (scrollScope !== null) designScroll = codeScroll = null
    scrollScope = scope
  }
  const isDesign = key.slice(sep + 1) === 'design'
  if (!isDesign) syncCodeScroll(key)
  const saved = isDesign ? designScroll : codeScroll
  const target = saved ? root?.querySelector<HTMLElement>(selector) : null
  if (!target || !saved) return null
  /* the panel's late content (sections that settle after a tab switch) must not let scroll anchoring move the place
     just restored, or that moved place is saved over the person's own */
  target.style.overflowAnchor = 'none'
  const place = { top: saved.top, left: saved.left }
  target.scrollTop = place.top
  target.scrollLeft = place.left
  target.dispatchEvent(new Event('scroll'))
  return place
}
export function focusInspectorPanel(): void {
  requestAnimationFrame(() => {
    const panel = document.querySelector<HTMLElement>('[data-inspector-panel]')
    ;(
      panel?.querySelector<HTMLElement>('[data-slot="panel-tab"][data-state="active"]') ??
      panel?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled])')
    )?.focus()
  })
}
