/** Renders previews one at a time so Sync All never stampedes the single-threaded renderer worker. */
export async function renderPreviewsSequentially<P extends { previewId: string }, R>(
  previews: readonly P[],
  renderOne: (preview: P) => Promise<R>,
  onProgress?: (done: number, total: number) => void,
): Promise<R[]> {
  const out: R[] = []
  for (const preview of previews) {
    out.push(await renderOne(preview))
    onProgress?.(out.length, previews.length)
  }
  return out
}
