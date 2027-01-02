import { afterEach, describe, expect, it, vi } from 'vitest'
import { dropMountWorkers } from '../src/lib/mountWorkers.ts'

afterEach(() => vi.unstubAllGlobals())

describe('dropMountWorkers', () => {
  it('unregisters the workers mounted code registered, and no other', async () => {
    const registration = (path: string) => ({ scope: `https://doop.test${path}`, unregister: vi.fn(async () => true) })
    const mount = registration('/api/mounts/apps/shop/main/')
    const app = registration('/')
    vi.stubGlobal('navigator', { serviceWorker: { getRegistrations: async () => [mount, app] } })
    await dropMountWorkers()
    expect(mount.unregister).toHaveBeenCalledOnce()
    expect(app.unregister).not.toHaveBeenCalled()
  })

  it('does nothing where there are no service workers', async () => {
    vi.stubGlobal('navigator', {})
    await expect(dropMountWorkers()).resolves.toBeUndefined()
  })
})
