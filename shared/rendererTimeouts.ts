/** Render and override run the renderer worker, so they get the long budget; proof export runs many renders in one request; the rest stay fast. */
export const RENDERER_TIMEOUTS = {
  renderMs: 30_000,
  proofMs: 120_000,
  defaultMs: 10_000,
} as const

export function rendererTimeoutMs(subpath: string): number {
  if (subpath === '/proof/export') return RENDERER_TIMEOUTS.proofMs
  return subpath === '/render' || subpath === '/override' ? RENDERER_TIMEOUTS.renderMs : RENDERER_TIMEOUTS.defaultMs
}
