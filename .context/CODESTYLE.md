# CODESTYLE - doop

## Formatting (Prettier, `.prettierrc.json`)

- No semicolons (`semi: false`).
- Single quotes (`singleQuote: true`).
- Print width 120.
- Trailing commas everywhere (`trailingComma: all`).
- Run `bun run format` to write, `bun run format:check` to verify (CI-gated).

## Linting (oxlint + a sliver of ESLint)

- `bun run lint` runs `oxlint --type-aware --deny-warnings .` and then `eslint . --max-warnings 0`;
  a warning from either fails CI the same as an error. oxlint
  (`.oxlintrc.json`) carries the whole rule set: oxlint's entire `correctness` category at `error`
  (so an upgrade's new rules apply; the few it turns off say why), the type-aware rules through
  tsgolint, the rest of ESLint and typescript recommended, and the React Compiler / hooks rules for `src/`. ESLint (`eslint.config.js`) remains for what
  oxlint cannot cover: the `no-restricted-syntax` selectors that ban `process.env` outside
  `server/env.ts` and, in `src/pages/**`, `src/components/**` and `src/integrations/**`, raw
  `<button>` / `<input>` / `<select>` / `<textarea>`, `role="button"` / `role="link"` on a plain
  element, arbitrary `text-[…]` / `rounded-[…]`, Tailwind's stock `text-xs`…`text-9xl` and
  `rounded` / `rounded-sm`…`rounded-3xl`, `leading-[…]` / `tracking-[…]`, `font-bold` /
  `font-extrabold` / `font-black` / `font-[…]`, and hex colours in `bg-[#…]` / `text-[#…]` /
  `border-[#…]` (compose `src/components/ui`, the named scale and the colour tokens instead;
  `src/components/ui/**` is exempt, and nothing else is), and
  `no-undef` for the plain JavaScript in `scripts/`, `ios/scripts/` and `public/` that no type
  check sees, and unicorn's `isolated-functions` ([below](#isolated-functions)); it loads no type information.
- `react/set-state-in-effect` and `react/exhaustive-deps` are at `error` for `src/`. Reset state
  from a changed prop during render (the `seen`/`setSeen` pattern), not in an effect; a genuine
  external-system sync may carry a scoped `eslint-disable-next-line` with a reason (oxlint honours
  `eslint-disable` comments). In a screen ESLint also lints (the component layer), write it as
  `oxlint-disable-next-line`: ESLint does not know oxlint's rules and reports a directive naming one.
- `typescript/no-floating-promises` is `error` everywhere, `.tsx` tests and `scripts/` included.
  Await, `.catch`, or `void` a promise on purpose; `void fn()` is for callees that already handle
  their own errors.
- `typescript/no-explicit-any` is `error`. The server exchanges broad JSON shapes with itself at
  its seams; an `any` there must be a commented `eslint-disable-next-line`, not a habit.
- `no-unused-vars` is `error`, with `_`-prefixed args/vars and rest-sibling destructuring exempted.
- `typescript/no-namespace` allows declarations (`declare global { namespace Express }` is how
  Express request typing is extended in this repo).
- `public/**/*.js` (the embeddable snippet) is treated as plain, unbundled, ES5-flavoured browser
  JS on purpose - it ships as-is to run wherever the host page runs. It gets a relaxed rule set
  (no-unused-expressions off, unused-vars allows caught errors) rather than the TS-project rules.
- Run `bun run lint` / `bun run lint:fix` (`lint:fix` lets oxlint autofix; review its edits).

## Dead code (knip)

- `bun run knip` (CI's lint job) fails on a file nothing imports, an export nothing outside its own module uses,
  and a dependency that is unused or missing from `package.json`. Delete what it finds. An entry point it cannot
  see (a path in a string) goes in `knip.jsonc`'s `entry`; an export kept although unused gets a `@public` JSDoc
  tag saying why, and anything else kept is listed in `knip.jsonc` with its reason beside it.

## Isolated functions

- A function handed to a browser page (`page.evaluate(fn)`, `evaluateOnNewDocument`, `waitForFunction`, `$eval`) is
  sent as its source text and runs there alone: it may use its arguments and the browser's globals, nothing else
  from its file (no imports, no module constants, no helpers beside it, no variables of the function that calls it).
  What it needs from the server comes in as an argument; a helper is declared inside it.
- Write it at the call, or, when it lives elsewhere, start its doc comment with `@isolated - ` and a reason.
  unicorn's `isolated-functions` (`eslint.config.js`, over `server/`, `shared/` and `cli/`) checks both, so a
  stray reference fails lint instead of throwing `… is not defined` in Chromium.

## Layer boundaries

`boundaries/layers` (an oxlint JS plugin, `scripts/lint-import-boundaries.mjs`, tested by
`tests/importBoundariesLint.test.ts`) resolves every import and keeps the layers apart:

- `shared/` imports only `shared/` and packages: it runs in the browser and on the server.
- `src/` imports nothing from `server/`.
- `server/` imports nothing from `src/`.

What both sides need goes in `shared/`. `tests/`, `scripts/` and the other folders are not checked.

## Markup attributes

Every `data-doop-*` attribute name comes from `DOOP_ATTR` in `shared/doopAttrs.ts`, with a line on what each
means: write `DOOP_ATTR.locked`, `` `[${DOOP_ATTR.drawing}]` ``, a `new RegExp` built from it, never the name in a
string. A new attribute gets its entry there first. Spelled out on purpose: tests, prose for agents and people,
`public/doop-sync.js` and functions handed to `page.evaluate`, which cannot import.

## Pre-commit (Husky + lint-staged)

- `.husky/pre-commit` runs `bunx lint-staged`.
- `*.{ts,tsx,js}` -> `oxlint --type-aware`, `eslint`, then `prettier --write`.
- `*.{json,css,md,html}` -> `prettier --write`.

## Commits

- Conventional commits, enforced by commitlint (`commitlint.config.js`,
  `@commitlint/config-conventional`).
- PRs land on `main` as a squash merge, so CI lints the **PR title**, not individual commit
  messages - see `.github/workflows/ci.yml`'s `commit-message` job.
- That job runs `scripts/ci/lint-pr-title.sh`: on PRs Dependabot opened, `Bump` is lowercased before linting, since
  Dependabot chooses the case itself and cannot be configured. Tests: `lintPrTitle.test.ts`.

## TypeScript

- `strict: true`, `noEmit: true` (type-check only; Vite and Node's type stripping handle the rest).
  `erasableSyntaxOnly` and `verbatimModuleSyntax` are on: Node strips server types at runtime, so no
  parameter properties or enums, and type-only imports use `import type`.
  `bun run typecheck` runs `tsgo`, the native TypeScript 7 compiler from `@typescript/native-preview`,
  which rejects `baseUrl` - keep path mapping in `paths` only. The `typescript` package stays at 5.x
  for editors and the ESLint parser.
- `noUncheckedIndexedAccess`: indexing an array, record, or regex match group yields
  `T | undefined`. Destructure with a default, guard with `if (!x) return`, or `?? ''` for capture
  groups; reserve `!` for indexes that are provably in range (a modulo, a checked length).
- `noFallthroughCasesInSwitch` and `noImplicitOverride` are on.
- Path alias `@/*` -> `./src/*`.
