import { build } from 'esbuild'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizePath, type Plugin } from 'vite'

/**
 * The frame runtime is built into one classic script and handed to the editor
 * as a string (`import FRAME_RUNTIME from 'virtual:frame-runtime'`), which
 * `FRAME_BOOTSTRAP` inlines into every frame's `srcdoc`. A frame is a
 * sandboxed iframe without `allow-same-origin`, so the script stays inline:
 * loaded from Doop's origin it would need its own CSP, caching and desktop
 * shell rules.
 *
 * esbuild bundles `main.ts` and everything it imports into one IIFE: every
 * module's top level lands in the one function scope, so nothing reaches the
 * window the design's scripts share, as the hand-written closure did. The
 * same plugin serves `bun run dev`, `vite build`, vitest, the browser-test
 * fixture build and Storybook, since they all load vite.config.ts.
 *
 * A production build minifies it, local names included: every frame on a
 * canvas compiles its own copy of the script, so its size is paid once per
 * frame. Nothing in the runtime reads a function's name or its own source
 * text, and the intrinsics `channel.ts` pins are property reads, which
 * minifying neither moves nor inlines. Everything else (the dev server,
 * vitest, Storybook's dev server) keeps it readable for the debugger.
 */

const FRAME_RUNTIME_MODULE = 'virtual:frame-runtime'
const RESOLVED_ID = '\0' + FRAME_RUNTIME_MODULE
const ENTRY = fileURLToPath(new URL('./main.ts', import.meta.url))

export interface BuiltFrameRuntime {
  code: string
  /** every source file in the bundle, normalized for Vite's watcher */
  inputs: string[]
}

export interface FrameRuntimeBuildOptions {
  /** shorten names and drop comments and whitespace: production builds */
  minify?: boolean
}

export async function buildFrameRuntime({ minify = false }: FrameRuntimeBuildOptions = {}): Promise<BuiltFrameRuntime> {
  const result = await build({
    entryPoints: [ENTRY],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    metafile: true,
    legalComments: 'none',
    minify,
    logLevel: 'silent',
    /* the closure was strict: esbuild emits the directive above the IIFE,
       which makes this one script element strict and nothing else */
    tsconfigRaw: { compilerOptions: { alwaysStrict: true } },
  })
  const code = result.outputFiles[0]?.text ?? ''
  /* the script sits inside <script data-v-boot>: either sequence would end
     or derail it there */
  if (/<\/script|<!--/i.test(code)) throw new Error('frame runtime: the built script cannot be inlined in <script>')
  /* one character above U+00FF anywhere, a comment included, makes V8 hold
     the whole script as a two-byte string, which costs every frame about
     0.8 ms more to compile. esbuild escapes them in strings and names, and
     minifying drops the comments that would carry one through (the readable
     build keeps some, so it is not held to this) */
  if (minify && /[Ā-￿]/.test(code)) throw new Error('frame runtime: the minified script holds a character above U+00FF')
  const inputs = Object.keys(result.metafile.inputs).map((input) => normalizePath(resolve(input)))
  return { code, inputs }
}

export function frameRuntime(): Plugin {
  let built: Promise<BuiltFrameRuntime> | null = null
  let inputs = new Set<string>()
  let minify = false
  function current(): Promise<BuiltFrameRuntime> {
    built ??= buildFrameRuntime({ minify }).catch((error: unknown) => {
      built = null // a syntax error mid-edit: build again on the next request
      throw error
    })
    return built
  }
  return {
    name: 'doop:frame-runtime',
    /* Vite's own notion of production: NODE_ENV=production, which `vite
       build` sets unless the environment already has a NODE_ENV (a --mode
       does not change it). So `vite build`, the browser-test fixture build
       and `build-storybook` minify, while the dev server and vitest do not,
       and `NODE_ENV=development vite build` gives a readable build to debug.
       `command === 'build'` alone would minify that last one too. */
    configResolved(config) {
      minify = config.isProduction
    },
    resolveId(id) {
      return id === FRAME_RUNTIME_MODULE ? RESOLVED_ID : null
    },
    async load(id) {
      if (id !== RESOLVED_ID) return null
      const runtime = await current()
      inputs = new Set(runtime.inputs)
      for (const input of runtime.inputs) this.addWatchFile(input)
      return `export default ${JSON.stringify(runtime.code)}`
    },
    /* `vite build --watch` */
    watchChange(id) {
      if (inputs.has(normalizePath(id))) built = null
    },
    /* the dev server: a changed runtime file rebuilds the script and updates
       the modules that inline it, so open frames load the new runtime */
    handleHotUpdate({ file, server, modules }) {
      if (!inputs.has(normalizePath(file))) return
      built = null
      const runtime = server.moduleGraph.getModuleById(RESOLVED_ID)
      if (!runtime) return
      server.moduleGraph.invalidateModule(runtime)
      return [...modules, runtime]
    },
  }
}
