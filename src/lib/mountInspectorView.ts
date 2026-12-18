/** Persisted Design | Code tab preference and same-scope scroll memory for the mount Inspector. */
export type MountInspectorTab = 'design' | 'code'
export const MOUNT_INSPECTOR_TAB_KEY = 'doop:mount-inspector-tab'

const scrollPositions = new Map<string, { top: number; left: number }>()
let activeScope: string | null = null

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
  if (sep > 0) activeScope = key.slice(0, sep)
  scrollPositions.set(key, { top, left })
}

export function clearMountInspectorScroll(): void {
  activeScope = null
  scrollPositions.clear()
}
export const resetMountInspectorScrollForTests = clearMountInspectorScroll

export function restoreMountInspectorScroll(root: HTMLElement | null, key: string | null, selector: string): void {
  if (!key) return
  const scope = key.slice(0, key.indexOf('|'))
  if (scope && activeScope !== scope) {
    if (activeScope !== null) scrollPositions.clear()
    activeScope = scope
  }
  const saved = scrollPositions.get(key)
  const target = saved ? root?.querySelector<HTMLElement>(selector) : null
  if (!target || !saved) return
  target.scrollTop = saved.top
  target.scrollLeft = saved.left
  target.dispatchEvent(new Event('scroll'))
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
