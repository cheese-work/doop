/** Persisted Design | Code tab preference and in-memory scroll positions for the mount Inspector. */
export type MountInspectorTab = 'design' | 'code'

export const MOUNT_INSPECTOR_TAB_KEY = 'doop:mount-inspector-tab'

const scrollPositions = new Map<string, { top: number; left: number }>()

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
  scrollPositions.set(key, { top, left })
}

export function readMountInspectorScroll(key: string): { top: number; left: number } | null {
  return scrollPositions.get(key) ?? null
}

export function resetMountInspectorScrollForTests(): void {
  scrollPositions.clear()
}

export function restoreMountInspectorScroll(
  root: HTMLElement | null,
  scrollKey: string | null,
  targetSelector: string,
): void {
  const saved = scrollKey ? readMountInspectorScroll(scrollKey) : null
  const target = saved ? root?.querySelector<HTMLElement>(targetSelector) : null
  if (!target || !saved) return
  target.scrollTop = saved.top
  target.scrollLeft = saved.left
  target.dispatchEvent(new Event('scroll'))
}

export function focusInspectorPanel(): void {
  requestAnimationFrame(() => {
    const panel = document.querySelector<HTMLElement>('[data-inspector-panel]')
    const target =
      panel?.querySelector<HTMLElement>('[data-slot="panel-tab"][data-state="active"]') ??
      panel?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled])')
    target?.focus()
  })
}
