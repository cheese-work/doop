import { existsSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer, type Server } from './harness.ts'

/* RC-257: every Cooper change gets a disposable preview, declared for Multica in .multica/environments.toml and
   run by scripts/preview-env.sh. The server binds loopback only; the Multica daemon's tailnet bridge (RC-244)
   is the one thing that publishes it, so the preview never reaches a LAN or public interface by itself. */

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')

describe('.multica/environments.toml', () => {
  it('declares the preview environment on the ports Multica reserves, with a bounded lifetime', () => {
    const toml = existsSync(new URL('../.multica/environments.toml', import.meta.url))
      ? read('.multica/environments.toml')
      : ''
    expect(toml).toMatch(/^\[environments\.preview\]$/m)
    expect(toml).toMatch(/^start = "sh scripts\/preview-env\.sh start"$/m)
    expect(toml).toMatch(/^url = "http:\/\/localhost:\$MULTICA_PORT"$/m)
    expect(toml).toMatch(/^ready = "http:\/\/127\.0\.0\.1:\$MULTICA_PORT\/healthz"$/m)
    expect(toml).toMatch(/^ttl = "8h"$/m)
  })
})

describe('scripts/preview-env.sh', () => {
  let script = ''
  beforeAll(() => {
    script = existsSync(new URL('../scripts/preview-env.sh', import.meta.url)) ? read('scripts/preview-env.sh') : ''
  })

  it('binds loopback only, on the reserved port, with a fresh database and assets per instance', () => {
    expect(script).toMatch(/HOST=127\.0\.0\.1/)
    expect(script).toMatch(/PORT="\$MULTICA_PORT"/)
    expect(script).toMatch(/DATABASE_URL=''/)
    expect(script).toMatch(/rm -rf "\$DIR"/)
    expect(script).not.toMatch(/0\.0\.0\.0/)
  })

  it('never hard-codes a port or prints the per-instance auth secret', () => {
    expect(script).not.toMatch(/\b4[34]00\b/)
    expect(script).not.toMatch(/echo[^\n]*BETTER_AUTH_SECRET/)
  })

  it('keeps instance data out of git', () => {
    expect(read('.gitignore')).toMatch(/^\/\.preview\/$/m)
  })
})

/** a non-loopback IPv4 address of this machine, if it has one */
function externalAddress(): string | undefined {
  return Object.values(networkInterfaces())
    .flat()
    .find((nic) => nic && nic.family === 'IPv4' && !nic.internal)?.address
}

function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

describe('HOST', () => {
  let server: Server
  beforeAll(async () => {
    server = await startServer({ HOST: '127.0.0.1' })
  }, 120_000)
  afterAll(() => server?.stop())

  it('answers on loopback', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/healthz`)
    expect(res.status).toBe(200)
  })

  it('does not listen on any other interface', async () => {
    const address = externalAddress()
    if (!address) return // a runner with loopback only has nothing else to refuse on
    expect(await connects(address, server.port)).toBe(false)
  })
})
