/**
 * Wait for something a test cannot await directly: a room message, a row an actor wrote, a store
 * that caught up. `check` runs at once and then every `interval` ms until it returns a truthy
 * value, which `until` resolves with; past `timeout` it rejects with the check's source, so a
 * failure says what it was waiting for. An error thrown by `check` is not retried: it fails the
 * wait at once.
 *
 * Not `vi.waitFor`: that one is done as soon as its callback returns without throwing, so
 * `vi.waitFor(() => ready())` passes on `false`. `expect.poll` is the other option when the wait
 * is an assertion.
 */

export interface UntilOptions {
  /** how long to keep checking, in ms (under vitest's 30 s test timeout, so this error wins) */
  timeout?: number
  /** pause between checks, in ms */
  interval?: number
  /** what is awaited, for the failure message; the check's source when unset */
  what?: string
}

type Truthy<T> = Exclude<T, false | 0 | '' | null | undefined>

export async function until<T>(check: () => T | Promise<T>, options: UntilOptions = {}): Promise<Truthy<T>> {
  const { timeout = 15_000, interval = 20 } = options
  /* made here, so its stack points at the caller rather than at a timer */
  const timedOut = new Error()
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value as Truthy<T>
    if (Date.now() >= deadline) {
      timedOut.message = `until: not true after ${timeout} ms: ${options.what ?? sourceOf(check)}`
      throw timedOut
    }
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
}

function sourceOf(check: () => unknown): string {
  const source = String(check).replace(/\s+/g, ' ')
  return source.length > 200 ? `${source.slice(0, 197)}...` : source
}
