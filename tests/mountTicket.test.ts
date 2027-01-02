import { describe, expect, it } from 'vitest'
import { issueMountTicket, verifyMountTicket } from '../server/mountTicket.ts'

const NOW = Date.UTC(2026, 11, 25, 9)
const HOUR = 3_600_000

const allows = (issuedFor: string, asked: string, now = NOW) =>
  verifyMountTicket(issueMountTicket(issuedFor, NOW), asked, now)

describe('mount ticket', () => {
  it('opens every file of the app and branch it was issued for', () => {
    expect(allows('/apps/shop/main/', '/apps/shop/main/assets/engine.wasm?v=2')).toBe(true)
    expect(allows('/apps/shop/feature%2Fx/', '/apps/shop/feature%2Fx/index.js')).toBe(true)
    expect(allows('/fixture/?screen=a', '/fixture/tile')).toBe(true)
    expect(allows('/index.html', '/mount.js')).toBe(true)
  })

  it.each([
    ['another app', '/apps/shop/main/', '/apps/other/main/index.js'],
    ['another branch', '/apps/shop/main/', '/apps/shop/next/index.js'],
    ['the app index', '/apps/shop/main/', '/apps/index.json'],
    ['another app, from the index', '/apps/index.json', '/apps/shop/main/'],
    ['another app, from a two-part path', '/apps/shop', '/apps/other/main/'],
    ['a sibling mount', '/fixture/', '/other/index.js'],
    ['an app, from a root file', '/index.html', '/apps/shop/main/'],
    ['an app, from an encoded `apps`', '/%61pps/shop/main/', '/apps/other/main/'],
    ['an app, from a name holding a slash', '/apps%2Fshop%2Fmain', '/apps%2Fother%2Fmain'],
  ])('refuses %s', (_case, issuedFor, asked) => {
    expect(allows(issuedFor, asked)).toBe(false)
  })

  it('works for at least 6 hours, then expires', () => {
    expect(allows('/apps/shop/main/', '/apps/shop/main/', NOW + 6 * HOUR)).toBe(true)
    expect(allows('/apps/shop/main/', '/apps/shop/main/', NOW + 12 * HOUR)).toBe(false)
  })

  it('stays the same within a time bucket, so cached files are reused', () => {
    expect(issueMountTicket('/apps/shop/main/', NOW)).toBe(issueMountTicket('/apps/shop/main/', NOW + HOUR))
  })

  it('refuses an altered ticket', () => {
    const [expires, signature] = issueMountTicket('/apps/shop/main/', NOW).split('.') as [string, string]
    const later = (parseInt(expires, 36) + 86_400).toString(36)
    const flipped = (signature.startsWith('A') ? 'B' : 'A') + signature.slice(1)
    for (const ticket of [`${later}.${signature}`, `${expires}.${flipped}`, expires, '', `${expires}.`])
      expect(verifyMountTicket(ticket, '/apps/shop/main/', NOW)).toBe(false)
  })
})
