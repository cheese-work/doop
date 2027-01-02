import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkPublicOAuth } from '../scripts/check-public-oauth.mjs'

/* RC-587: the deploy fails when OAuth metadata on the public host names a host
   an outside client cannot reach. */

const PUBLIC = 'https://doop.example'

function served(issuer: string, status = 200) {
  return async (url: string | URL | Request) =>
    Response.json(
      String(url).includes('protected-resource')
        ? { resource: `${PUBLIC}/mcp`, authorization_servers: [issuer] }
        : { issuer, token_endpoint: `${issuer}/api/auth/mcp/token`, scopes_supported: ['openid'] },
      { status },
    )
}

const dns: Record<string, string[]> = {
  'doop.example': ['93.184.216.34', '2606:2800:220:1::1'],
  'tailnet.example': ['100.101.102.103'],
}
const lookup = async (host: string) => dns[host] ?? []

describe('public OAuth metadata guard', () => {
  it('passes when every named host resolves publicly', async () => {
    expect(await checkPublicOAuth(PUBLIC, { fetchImpl: served(PUBLIC), lookup })).toEqual([])
  })

  it.each([
    ['https://node.tail1234.ts.net:34443', 'node.tail1234.ts.net does not resolve in public DNS'],
    ['https://tailnet.example', 'tailnet.example resolves to a private address'],
    ['http://127.0.0.1:4400', '127.0.0.1 resolves to a private address'],
  ])('fails when the issuer is %s', async (issuer, problem) => {
    expect(await checkPublicOAuth(PUBLIC, { fetchImpl: served(issuer), lookup })).toEqual([problem])
  })

  it('fails when a document is not served or DNS cannot be asked', async () => {
    expect(await checkPublicOAuth(PUBLIC, { fetchImpl: served(PUBLIC, 302), lookup })).toHaveLength(2)
    const broken = async () => Promise.reject(new Error('SERVFAIL'))
    expect(await checkPublicOAuth(PUBLIC, { fetchImpl: served(PUBLIC), lookup: broken })).toEqual([
      'doop.example could not be looked up: SERVFAIL',
    ])
  })

  it('runs after a deploy on a hosted runner, outside what triggers a rollback', () => {
    const wf = readFileSync('.github/workflows/cd-deploy.yml', 'utf8')
    const job = /^ {2}public-oauth:\n([\s\S]*?)(?=^ {2}[a-z][a-z-]*:\n)/m.exec(wf)?.[1] ?? ''
    expect(job).toContain('runs-on: ubuntu-latest')
    expect(job).toContain('scripts/check-public-oauth.mjs')
    expect(/^ {2}rollback:\n {4}needs: (.*)$/m.exec(wf)?.[1]).not.toContain('public-oauth')
  })
})
