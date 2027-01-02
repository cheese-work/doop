#!/usr/bin/env node
/* RC-587: fails when the OAuth metadata served on the public host names a host that public DNS cannot
   resolve, which breaks MCP browser sign-in for everyone outside the private network.
   Usage: node scripts/check-public-oauth.mjs https://doop.example */
import { Resolver } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { pathToFileURL } from 'node:url'

const DOCUMENTS = ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp']
/* asked directly: the machine's own resolver may know private names (MagicDNS) */
const PUBLIC_RESOLVERS = ['1.1.1.1', '8.8.8.8']

const unroutable = new BlockList()
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
])
  unroutable.addSubnet(net, prefix, 'ipv4')
unroutable.addAddress('::1', 'ipv6')
unroutable.addSubnet('fc00::', 7, 'ipv6')
unroutable.addSubnet('fe80::', 10, 'ipv6')

const isPublic = (address) => !unroutable.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')

async function publicLookup(host) {
  const resolver = new Resolver({ timeout: 5000, tries: 3 })
  resolver.setServers(PUBLIC_RESOLVERS)
  const absent = (error) => {
    if (error.code === 'ENOTFOUND' || error.code === 'ENODATA') return []
    throw error
  }
  const answers = await Promise.all([resolver.resolve4(host).catch(absent), resolver.resolve6(host).catch(absent)])
  return answers.flat()
}

function namedHosts(value, hosts = new Set()) {
  if (typeof value === 'string' && /^https?:\/\//i.test(value)) hosts.add(new URL(value).hostname)
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => namedHosts(v, hosts))
  return hosts
}

/** The problems found, empty when every named host is reachable from the public internet. */
export async function checkPublicOAuth(publicUrl, { fetchImpl = fetch, lookup = publicLookup } = {}) {
  const problems = []
  const hosts = new Set()
  for (const path of DOCUMENTS) {
    const url = new URL(path, publicUrl).href
    try {
      const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
      if (res.status !== 200) problems.push(`${url} answered ${res.status}`)
      else namedHosts(await res.json(), hosts)
    } catch (error) {
      problems.push(`${url} could not be read: ${error.message}`)
    }
  }
  for (const host of hosts) {
    const literal = host.replace(/^\[|\]$/g, '')
    try {
      const addresses = isIP(literal) ? [literal] : await lookup(host)
      if (!addresses.length) problems.push(`${host} does not resolve in public DNS`)
      else if (!addresses.every(isPublic)) problems.push(`${host} resolves to a private address`)
    } catch (error) {
      problems.push(`${host} could not be looked up: ${error.message}`)
    }
  }
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const publicUrl = process.argv[2]
  if (!publicUrl) {
    console.error('usage: check-public-oauth.mjs <public URL>')
    process.exit(2)
  }
  const problems = await checkPublicOAuth(publicUrl)
  for (const problem of problems) console.error(`public-oauth: ${problem}`)
  if (!problems.length) console.log(`public-oauth: OK (${publicUrl})`)
  process.exitCode = problems.length ? 1 : 0
}
