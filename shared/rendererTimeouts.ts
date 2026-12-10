/** Render and override run the renderer worker, so they get the long budget; the rest stay fast. */
export const RENDERER_TIMEOUTS = {
  renderMs: 30_000,
  defaultMs: 10_000,
} as const

export function rendererTimeoutMs(subpath: string): number {
  return subpath === '/render' || subpath === '/override' ? RENDERER_TIMEOUTS.renderMs : RENDERER_TIMEOUTS.defaultMs
}
