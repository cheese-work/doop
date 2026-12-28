import { afterEach, expect, it } from 'vitest'
import { isMountHost, mountOriginFor } from '../server/mountPublicOrigin.ts'
import { stubEnv, unstubAllEnvs } from './envStub.ts'

afterEach(unstubAllEnvs)

it('keeps the viewer host available when the mount site overlaps a viewer site', () => {
  stubEnv('BETTER_AUTH_URL', 'https://viewer.example.test')
  stubEnv('TRUSTED_ORIGINS', 'https://alias.other.test')
  for (const host of ['viewer.example.test', 'mount.example.test', 'mount.other.test']) {
    stubEnv('MOUNT_PUBLIC_ORIGIN', 'https://' + host)
    expect(isMountHost(host)).toBe(false)
    expect(mountOriginFor('viewer.example.test')).toBeNull()
  }
})

it('reserves only the configured host on a separate site', () => {
  stubEnv('BETTER_AUTH_URL', 'https://viewer.example.test')
  stubEnv('TRUSTED_ORIGINS', 'https://alias.other.test')
  stubEnv('MOUNT_PUBLIC_ORIGIN', 'https://assets.mount.test')
  expect(isMountHost('viewer.example.test')).toBe(false)
  expect(isMountHost('assets.mount.test')).toBe(true)
  expect(mountOriginFor('viewer.example.test')).toBe('https://assets.mount.test')
  expect(mountOriginFor('unlisted.mount.test')).toBeNull()
})
