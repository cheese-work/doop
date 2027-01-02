import { createHash, randomBytes } from 'node:crypto'
import { request, type IncomingHttpHeaders } from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { authorizeResumePath } from '../shared/signInPath.ts'
import { Client, startServer, type Server } from './harness.ts'

/* One instance, two names: BETTER_AUTH_URL may be a private (tailnet) host while
   people outside reach it on a public one listed in TRUSTED_ORIGINS. MCP OAuth
   discovery has to send each client back to the name it came in on. */

const PUBLIC_ORIGIN = 'https://doop.example'

let server: Server

beforeAll(async () => {
  server = await startServer({ TRUSTED_ORIGINS: PUBLIC_ORIGIN })
}, 70_000)

afterAll(() => server?.stop())

/* fetch() cannot set Host, which is what a proxy forwards */
function send(
  origin: string | null,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  const url = origin ? new URL(origin) : null
  const proxied = url ? { Host: url.host, 'X-Forwarded-Proto': url.protocol.slice(0, -1) } : {}
  return new Promise((resolve, reject) => {
    const options = { method: init.method ?? 'GET', headers: { ...init.headers, ...proxied } }
    const req = request(`${server.base}${path}`, options, (res) => {
      let body = ''
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end(init.body)
  })
}

async function getAs(origin: string | null, path: string): Promise<Record<string, unknown>> {
  return JSON.parse((await send(origin, path)).body) as Record<string, unknown>
}

const AUTH_SERVER_PATHS = ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']
const ENDPOINTS = ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'userinfo_endpoint', 'jwks_uri']

describe('MCP OAuth discovery on a second trusted origin', () => {
  it.each(AUTH_SERVER_PATHS)('%s names only the origin the client came in on', async (path) => {
    const doc = await getAs(PUBLIC_ORIGIN, path)
    expect(doc.issuer).toBe(PUBLIC_ORIGIN)
    for (const key of ENDPOINTS) expect(String(doc[key]).startsWith(`${PUBLIC_ORIGIN}/`), key).toBe(true)
    expect(JSON.stringify(doc)).not.toContain(server.base)
  })

  it('protected-resource metadata points at the same authorization server', async () => {
    const doc = await getAs(PUBLIC_ORIGIN, '/.well-known/oauth-protected-resource/mcp')
    expect(doc.resource).toBe(`${PUBLIC_ORIGIN}/mcp`)
    expect(doc.authorization_servers).toEqual([PUBLIC_ORIGIN])
    expect(doc.jwks_uri).toBe(`${PUBLIC_ORIGIN}/api/auth/jwks`)
  })

  it('keeps the canonical origin for itself', async () => {
    const doc = await getAs(null, AUTH_SERVER_PATHS[0]!)
    expect(doc.issuer).toBe(server.base)
    expect(doc.token_endpoint).toBe(`${server.base}/api/auth/oauth2/token`)
  })

  it('never echoes an origin the instance does not list', async () => {
    const doc = await getAs('https://evil.example', AUTH_SERVER_PATHS[0]!)
    expect(doc.issuer).toBe(server.base)
    const resource = await getAs('https://evil.example', '/.well-known/oauth-protected-resource')
    expect(resource.authorization_servers).toEqual([server.base])
  })

  it('carries a sign-in from discovery to a token without leaving the public origin', async () => {
    const email = 'outside@test.dev'
    await new Client(server).signUp(email, 'Outside')
    const meta = await getAs(PUBLIC_ORIGIN, AUTH_SERVER_PATHS[0]!)
    const path = (key: string) => new URL(String(meta[key])).pathname
    const json = { 'Content-Type': 'application/json' }
    const redirectUri = 'http://127.0.0.1:33418/callback'
    const registered = await send(PUBLIC_ORIGIN, path('registration_endpoint'), {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        client_name: 'Claude Code',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      }),
    })
    const { client_id } = JSON.parse(registered.body) as { client_id: string }
    const verifier = randomBytes(32).toString('base64url')
    const query = new URLSearchParams({
      client_id,
      response_type: 'code',
      redirect_uri: redirectUri,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })

    /* signed out: on to this origin's sign-in page, not the canonical one */
    const authorize = await send(PUBLIC_ORIGIN, `${path('authorization_endpoint')}?${query}`)
    expect(authorize.status).toBe(302)
    expect(authorize.headers.location).toMatch(/^\/auth\?/)
    const jar = (headers: IncomingHttpHeaders) => (headers['set-cookie'] ?? []).map((c) => c.split(';')[0]).join('; ')
    const signIn = await send(PUBLIC_ORIGIN, '/api/auth/sign-in/email', {
      method: 'POST',
      headers: { ...json, Origin: PUBLIC_ORIGIN, Cookie: jar(authorize.headers), 'Sec-Fetch-Mode': 'cors' },
      body: JSON.stringify({ email, password: 'password12345' }),
    })
    expect(signIn.status).toBe(200)
    /* v0.18 resumes the signed request explicitly after sign-in, as AuthPage does. */
    const resumed = await send(
      PUBLIC_ORIGIN,
      authorizeResumePath(new URL(authorize.headers.location!, PUBLIC_ORIGIN).search),
      {
        headers: { Cookie: jar(signIn.headers), 'Sec-Fetch-Mode': 'navigate' },
      },
    )
    expect(resumed.status).toBe(302)
    const consent = new URL(resumed.headers.location!, PUBLIC_ORIGIN)
    expect(consent.origin).toBe(PUBLIC_ORIGIN)
    expect(consent.pathname).toBe('/oauth/consent')

    const approved = await send(PUBLIC_ORIGIN, '/api/mcp-consent', {
      method: 'POST',
      headers: { ...json, Origin: PUBLIC_ORIGIN, Cookie: jar(signIn.headers) },
      body: JSON.stringify({ accept: true, oauth_query: consent.search.slice(1) }),
    })
    const callback = new URL((JSON.parse(approved.body) as { redirectURI: string }).redirectURI)
    const token = await send(PUBLIC_ORIGIN, path('token_endpoint'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: callback.searchParams.get('code')!,
        client_id,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }).toString(),
    })
    expect(token.status).toBe(200)
  })
})
