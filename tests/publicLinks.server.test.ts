import { describe, expect, it } from 'vitest'
import { publicLinkOrigin } from '../server/links.ts'

/* RC-448: BETTER_AUTH_URL may be a private host; links handed to people use the public one. */

const PRIVATE = 'https://box.tailnet.ts.net:34443'

describe('publicLinkOrigin', () => {
  it('takes the first https trusted origin, as an origin', () => {
    expect(publicLinkOrigin(PRIVATE, ['https://doop.example/', 'https://other.example'])).toBe('https://doop.example')
  })

  it('skips entries that name no public https host', () => {
    const trusted = ['not a url', 'http://10.0.0.1:4400', 'https://*.example.com', 'https://doop.example']
    expect(publicLinkOrigin(PRIVATE, trusted)).toBe('https://doop.example')
  })

  it('keeps the canonical origin when nothing else is listed', () => {
    expect(publicLinkOrigin(PRIVATE, [])).toBe(PRIVATE)
    expect(publicLinkOrigin('http://localhost:4300', ['http://127.0.0.1:4300'])).toBe('http://localhost:4300')
  })
})
