import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterAll, beforeAll, expect, it } from 'vitest'

/**
 * DOOP_MCP_DEFAULT_URL (CHE-12850): a self-hosted build points the MCPB at its own /mcp
 * endpoint; the tracked claude-extension/manifest.json never changes. Output goes to a
 * temp directory so this file cannot race tests/claudeExtension.test.ts on public/.
 */

let directory: string

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'doop-mcpb-url-'))
}, 30_000)

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
})

async function build(env: Record<string, string>, name: string) {
  const output = join(directory, name)
  execFileSync(process.execPath, ['scripts/build-claude-extension.mjs'], {
    env: { ...process.env, DOOP_MCPB_OUTPUT: output, DOOP_MCP_DEFAULT_URL: '', ...env },
  })
  const zip = await JSZip.loadAsync(await readFile(output))
  return JSON.parse(await zip.file('manifest.json')!.async('string')) as {
    user_config: { server_url: { default: string } }
    server: { mcp_config: { args: string[] } }
  }
}

it('keeps https://doop.design/mcp when DOOP_MCP_DEFAULT_URL is unset', async () => {
  const manifest = await build({}, 'default.mcpb')
  expect(manifest.user_config.server_url.default).toBe('https://doop.design/mcp')
}, 60_000)

it('overrides user_config.server_url.default inside the archive and leaves the tracked manifest alone', async () => {
  const tracked = await readFile('claude-extension/manifest.json', 'utf8')
  const url = 'https://congvc-c00.taila6fa8a.ts.net:34443/mcp'
  const manifest = await build({ DOOP_MCP_DEFAULT_URL: url }, 'tevo.mcpb')
  expect(manifest.user_config.server_url.default).toBe(url)
  // everything else in the manifest still installs the same proxy
  expect(manifest.server.mcp_config.args).toContain('${user_config.server_url}')
  expect(await readFile('claude-extension/manifest.json', 'utf8')).toBe(tracked)
}, 60_000)

it('refuses a non-http(s) override instead of shipping a broken extension', async () => {
  expect(() =>
    execFileSync(process.execPath, ['scripts/build-claude-extension.mjs'], {
      env: {
        ...process.env,
        DOOP_MCPB_OUTPUT: join(directory, 'bad.mcpb'),
        DOOP_MCP_DEFAULT_URL: 'javascript:alert(1)',
      },
      stdio: 'pipe',
    }),
  ).toThrow()
}, 60_000)
