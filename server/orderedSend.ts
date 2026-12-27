/** Preserve socket message order while authorization or transport awaits I/O. */
const pending = new WeakMap<object, Promise<void>>()
export function orderedSend(socket: object, send: () => Promise<void>): Promise<void> {
  const next = (pending.get(socket) ?? Promise.resolve()).catch(() => {}).then(send)
  pending.set(socket, next)
  return next
}
