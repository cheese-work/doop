/**
 * Renders previews one at a time so Sync All never stampedes the single-threaded renderer worker.
 * `onItem` runs after each render, before the next one starts, so the caller can act on a result
 * as soon as it arrives. Returning false stops the loop; results so far are still returned.
 */
export async function renderPreviewsSequentially<P extends { previewId: string }, R>(
  previews: readonly P[],
  renderOne: (preview: P) => Promise<R>,
  onProgress?: (done: number, total: number) => void,
  onItem?: (preview: P, result: R) => Promise<boolean>,
): Promise<R[]> {
  const out: R[] = []
  for (const preview of previews) {
    const result = await renderOne(preview)
    out.push(result)
    onProgress?.(out.length, previews.length)
    if (onItem && !(await onItem(preview, result))) break
  }
  return out
}
