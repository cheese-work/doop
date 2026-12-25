import { readdirSync } from 'node:fs'
import { mergeConfig, type UserConfig } from 'vite'
import app from '../vite.config.ts'
import { MOUNT_PAGE_PROTOCOL, mountPageBridge } from '../shared/mountPage.ts'

/* the server puts the bridge into every mounted page (server/mountProxy.ts); the fixtures that stand in for one get it
   here, so the tests run them as isolated as a real mount */
const BRIDGE = `<script>(${mountPageBridge.toString()})(${JSON.stringify(MOUNT_PAGE_PROTOCOL)}, false)</script>`

/* The production build the browser tests load (tests/browser.ts runs it once
   per test run): the app's own build with every fixture page as an entry
   beside index.html, minified as it ships. No .env file is read, so the pages
   are the same on every machine, and no source maps are written: nothing
   reads them, and the build stays about a second. */
const pages: UserConfig = {
  plugins: [
    {
      name: 'mount-page-bridge',
      transformIndexHtml: (html, page) =>
        /mount\w*Page\.html$/i.test(page.filename) ? html.replace('<head>', () => `<head>${BRIDGE}`) : html,
    },
  ],
  logLevel: 'error',
  envDir: false,
  build: {
    emptyOutDir: true,
    sourcemap: false,
    reportCompressedSize: false,
    rollupOptions: {
      input: [
        'index.html',
        ...readdirSync('tests/fixtures')
          .filter((name) => name.endsWith('.html'))
          .map((name) => `tests/fixtures/${name}`),
      ],
    },
  },
}

export default mergeConfig(app as UserConfig, pages)
