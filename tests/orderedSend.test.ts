import { expect, it } from 'vitest'
import { orderedSend } from '../server/orderedSend.ts'
it('keeps init before subsequent updates when the first authorization is slower', async () => {
  const socket = {}
  const sent: string[] = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const first = orderedSend(socket, async () => {
    await gate
    sent.push('init')
  })
  const second = orderedSend(socket, async () => {
    sent.push('update')
  })
  const other = orderedSend({}, async () => {
    sent.push('other socket')
  })
  await other
  expect(sent).toEqual(['other socket'])
  release()
  await Promise.all([first, second])
  expect(sent).toEqual(['other socket', 'init', 'update'])
})
it('reports a failed validation and allows the caller to close without poisoning the queue', async () => {
  const socket = {}
  await expect(
    orderedSend(socket, async () => {
      throw new Error('revoked')
    }),
  ).rejects.toThrow('revoked')
  const sent: string[] = []
  await orderedSend(socket, async () => {
    sent.push('next')
  })
  expect(sent).toEqual(['next'])
})
