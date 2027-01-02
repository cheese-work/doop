import { MOUNT_VIEW } from './mountViewId.ts'

export const DEFAULT_MOUNT_VIEW = 'default'

export function isCommentMountView(value: unknown): value is string {
  return typeof value === 'string' && (value === DEFAULT_MOUNT_VIEW || MOUNT_VIEW.test(value))
}
