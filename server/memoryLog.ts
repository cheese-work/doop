import { store } from './store.ts'

/**
 * One plain line every few minutes (MEMORY_LOG_MS, production only) with what the process holds
 * against what it has loaded, so the logs show memory growth beside its cause:
 *
 *   [memory] heap 2,310 MB, rss 5,402 MB, 18,652 canvases (131 with pages loaded), 402 pages
 *
 * Heap and RSS are `process.memoryUsage()` as is, between garbage collections; the counts are the
 * store's (`store.stats()`, also on /healthz/store).
 */
function memoryLine(): string {
  const { heapUsed, rss } = process.memoryUsage()
  const { canvases, loaded, pages } = store.stats()
  const n = (value: number) => value.toLocaleString('en-US')
  const mb = (bytes: number) => n(Math.round(bytes / 2 ** 20))
  return `[memory] heap ${mb(heapUsed)} MB, rss ${mb(rss)} MB, ${n(canvases)} canvases (${n(loaded)} with pages loaded), ${n(pages)} pages`
}

/** Logs `memoryLine()` every `everyMs`; 0 logs nothing. */
export function startMemoryLog(everyMs: number): void {
  if (everyMs > 0) setInterval(() => console.log(memoryLine()), everyMs).unref()
}
