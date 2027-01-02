import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { connect } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readRevision } from '../server/revision.ts'
import { startServer, type Server } from './harness.ts'

/* RC-257: every Doop change gets a disposable preview, declared for Multica in .multica/environments.toml and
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
    expect(toml).toMatch(/^stop = "sh scripts\/preview-env\.sh stop"$/m)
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

  it('builds a clean export of HEAD per instance, so uncommitted edits and other builds never reach it', () => {
    expect(script).toMatch(/git -C "\$ROOT" archive --format=tar "\$revision"/)
    expect(script).not.toMatch(/"\$ROOT\/dist"/)
    expect(script).not.toMatch(/"\$ROOT\/node_modules/)
    expect(script).toMatch(/DOOP_REVISION="\$revision"/)
  })

  it('runs the server on the repo Node toolchain, like `bun start` and the image (tsx is only a transitive dependency since v0.16.0)', () => {
    expect(script).toMatch(/^ {2}node "\$SRC\/server\/index\.ts" &$/m)
    expect(script).not.toMatch(/\btsx\b/)
  })

  it('keeps instance data out of git', () => {
    expect(read('.gitignore')).toMatch(/^\/\.preview\/$/m)
  })
})

describe.skipIf(process.platform === 'win32')('preview stop hook', () => {
  it('removes only data for the reserved port and succeeds when repeated', () => {
    const root = mkdtempSync(join(tmpdir(), 'doop-preview-stop-'))
    try {
      const script = join(root, 'scripts', 'preview-env.sh')
      const instance = join(root, '.preview', 'env-41010')
      const sibling = join(root, '.preview', 'env-41020')
      mkdirSync(join(root, 'scripts'))
      copyFileSync(new URL('../scripts/preview-env.sh', import.meta.url), script)
      mkdirSync(join(instance, 'run', 'data'), { recursive: true })
      mkdirSync(join(sibling, 'run', 'data'), { recursive: true })

      const stop = () => spawnSync('sh', [script, 'stop'], { env: { MULTICA_PORT: '41010' } })
      expect(stop().status).toBe(0)
      expect(existsSync(instance)).toBe(false)
      expect(existsSync(join(sibling, 'run', 'data'))).toBe(true)
      expect(stop().status).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('refuses to clean through a symlinked preview root', () => {
    const root = mkdtempSync(join(tmpdir(), 'doop-preview-stop-'))
    try {
      const script = join(root, 'scripts', 'preview-env.sh')
      const unrelated = join(root, 'unrelated')
      const instance = join(unrelated, 'env-41010')
      mkdirSync(join(root, 'scripts'))
      copyFileSync(new URL('../scripts/preview-env.sh', import.meta.url), script)
      mkdirSync(instance, { recursive: true })
      symlinkSync(unrelated, join(root, '.preview'), 'dir')

      const result = spawnSync('sh', [script, 'stop'], { env: { MULTICA_PORT: '41010' } })
      expect(result.status).toBe(1)
      expect(existsSync(instance)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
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

const SHA = 'e'.repeat(40)

describe('readRevision fallback', () => {
  const missing = '/nonexistent/doop-revision'

  it('uses the stamped DOOP_REVISION when there is no image REVISION file', () => {
    expect(readRevision(missing, SHA)).toBe(SHA)
  })

  it('still says unknown for a missing or malformed stamp', () => {
    expect(readRevision(missing, '')).toBe('unknown')
    expect(readRevision(missing, SHA.slice(0, 8))).toBe('unknown')
  })
})

describe('the preview server (HOST, DOOP_REVISION)', () => {
  let server: Server
  beforeAll(async () => {
    server = await startServer({ HOST: '127.0.0.1', DOOP_REVISION: SHA })
  }, 120_000)

  it('reports the full stamped revision on /healthz', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/healthz`)
    expect(((await res.json()) as { revision: string }).revision).toBe(SHA)
  })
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
