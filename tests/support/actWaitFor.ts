import { act } from 'react'
import { vi } from 'vitest'

/**
 * `vi.waitFor` for a test that renders React: each attempt runs right after an act scope closes, so
 * the renders and effects queued since the last attempt are in the DOM when it looks, and one more
 * closes after the check passes, for what the state it saw renders.
 *
 * Wrapping the whole wait in one `act` does not work: React holds every render scheduled inside an
 * open async act scope until the scope ends, and the scope ends only when the wait does, so a check
 * that needs a render (a button enabled by state set from a timer) never sees it and times out.
 */
export async function actWaitFor<T>(check: () => T): Promise<T> {
  const result = await vi.waitFor(async () => {
    await act(async () => {})
    return check()
  })
  await act(async () => {})
  return result
}
