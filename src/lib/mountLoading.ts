/**
 * What a mounted frame says while its page boots. A large Compose build on a slow link can take a minute, so a fixed
 * short timer must not call it failed: the frame says it is loading, then that it is still loading, and only past a
 * long ceiling that it did not start, with a Retry. The clock runs only while the frame's page is actually loading.
 */

export type MountLoadPhase = 'loading' | 'slow' | 'failed'

/** Thresholds in ms. Mutable so a browser test can shorten them; the app never changes them. */
export const MOUNT_LOADING = {
  /** past this, "still loading" instead of "loading" */
  slowMs: 12_000,
  /** past this with no `mount:ready`, the frame offers Retry */
  failMs: 90_000,
}

export function mountLoadPhase(
  elapsedMs: number,
  limits: { slowMs: number; failMs: number } = MOUNT_LOADING,
): MountLoadPhase {
  if (elapsedMs >= limits.failMs) return 'failed'
  if (elapsedMs >= limits.slowMs) return 'slow'
  return 'loading'
}
