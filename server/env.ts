import { bool, cleanEnv, EnvMissingError, makeExactValidator, port, str } from 'envalid'
import type { ReporterOptions } from 'envalid'
import { createHash } from 'node:crypto'
import {
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_KIMI_CODE_MODEL,
  DEFAULT_KIMI_MODEL,
  DEFAULT_MISTRAL_MODEL,
  DEFAULT_OPENROUTER_MODEL,
} from '../shared/modelMenu.ts'
import { FALLBACK_LOCALE, LOCALES } from '../shared/locales.ts'

/**
 * Every environment variable the server reads, declared once with its type
 * and default and parsed at boot. A bad value (a port that is not a number, a
 * boolean that is neither true nor false, a missing production secret) fails
 * the process on startup with a message naming the variable, instead of
 * surfacing later as odd behaviour on whichever request first touches it.
 *
 * Call sites read `env.X` and get a typed value. Keep reads where they are:
 * a module-level constant stays module-level, a read inside a function stays
 * inside the function — the second kind is what lets unit tests flip a
 * variable at runtime (see tests/envStub.ts).
 *
 * `.env.example` is the human-facing documentation; tests/env.test.ts checks
 * that every key declared here is listed there.
 *
 * The Gemini cloud worker (server/geminiCloudWorkerMain.ts) is a separate
 * process with its own three variables and does not load this schema.
 */

/* ------------------------------------------------------------------ */
/* custom validators                                                   */
/* ------------------------------------------------------------------ */

/** An absolute http(s) URL with any trailing slash removed, so call sites
 *  can append paths without producing `//`. */
const origin = makeExactValidator<string>((input) => {
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    throw new TypeError(`Invalid URL: "${input}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError(`Invalid URL (expected http or https): "${input}"`)
  }
  return input.replace(/\/+$/, '')
})

/** A secret of at least `minimum` characters: a short shared token is guessable. */
const secret = (minimum: number) =>
  makeExactValidator<string>((input) => {
    if (input.length < minimum) throw new TypeError(`Too short (expected >= ${minimum} characters)`)
    return input
  })

/** A string with surrounding whitespace removed (a token pasted with a trailing newline must still match). */
const trimmed = makeExactValidator<string>((input) => input.trim())

/** Comma-separated values, trimmed, empties dropped. */
const list = makeExactValidator<string[]>((input) =>
  input
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
)

export interface SecretKey {
  id: string
  key: Buffer
}

/** `id:base64,id:base64` — 32-byte AES keys, the first one active, the rest
 *  kept only to open values sealed before a rotation (server/secretBox.ts). */
const secretKeys = makeExactValidator<SecretKey[]>((input) => {
  const keys = input
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [id = '', encoded = ''] = entry.split(':')
      if (!/^[a-z0-9-]+$/i.test(id)) throw new TypeError(`Invalid key id (letters, digits, -): "${id}"`)
      const key = Buffer.from(encoded, 'base64')
      if (key.length !== 32) throw new TypeError(`Key "${id}" must be 32 bytes of base64 (openssl rand -base64 32)`)
      return { id, key }
    })
  /* a set but empty-looking value (`,`) is a typo, not a request for plaintext */
  if (keys.length === 0) throw new TypeError('At least one encryption key must be supplied')
  if (new Set(keys.map((k) => k.id)).size !== keys.length) throw new TypeError('Key ids must be unique')
  return keys
})

/* development and tests seal with a fixed key, so the encrypted path is the
   one every local run exercises */
const DEV_SECRET_KEYS: SecretKey[] = [
  { id: 'dev', key: createHash('sha256').update('doop-dev-secrets-key-not-for-production').digest() },
]

const int = (minimum: number) =>
  makeExactValidator<number>((input) => {
    const n = Number(input)
    if (!Number.isInteger(n) || n < minimum) throw new TypeError(`Invalid integer (expected >= ${minimum}): "${input}"`)
    return n
  })

/** A per-minute cap: 0 would refuse every call, so the floor is 1. */
const perMinute = int(1)
const nonNegativeInt = int(0)
const positiveInt = int(1)

/* ------------------------------------------------------------------ */
/* schema                                                              */
/* ------------------------------------------------------------------ */

const schema = {
  NODE_ENV: str({ choices: ['development', 'test', 'production'], default: 'development' }),
  PORT: port({ default: 4400 }),
  /* the address to listen on; unset = every interface. The Multica preview (scripts/preview-env.sh) sets 127.0.0.1 */
  HOST: str({ default: undefined }),
  /* the interface language for anyone who has not picked one in Settings */
  DEFAULT_LOCALE: str({ choices: LOCALES, default: FALLBACK_LOCALE }),
  /* unset = embedded Postgres (PGlite) under ./data/pg */
  DATABASE_URL: str({ default: undefined }),
  /* set by deploy/cd/compose.image.yml: the deploy ran the migrations already (server/db/migrate.ts) */
  DOOP_SKIP_MIGRATIONS: bool({ default: false }),

  /* ---------------------------------------------------------- auth */
  BETTER_AUTH_SECRET: str({
    devDefault: 'doop-dev-secret-not-for-production',
    desc: 'Signs sessions and OAuth tokens; must be set in production',
  }),
  BETTER_AUTH_URL: origin({
    devDefault: 'http://localhost:4300',
    desc: 'The public origin, e.g. https://doop.app; must be set in production',
  }),
  /* unset in production = user credentials stored unencrypted (boot warns) */
  SECRETS_ENCRYPTION_KEYS: secretKeys({ default: [], devDefault: DEV_SECRET_KEYS }),
  TRUSTED_ORIGINS: list({ default: [] }),
  AUTH_IP_HEADERS: list({ default: [] }),
  AUTH_TRUSTED_PROXIES: list({ default: [] }),
  SIGNUP_EMAIL_DOMAINS: list({ default: [] }),
  ADMIN_EMAILS: list({ default: [] }),
  CANVAS_PERFORMANCE_READER_IDS: list({ default: [] }),
  /* account ids that may unlock a locked frame (CHE-6626); empty = nobody can */
  DOOP_LOCK_OWNERS: list({ default: [] }),
  /* HMAC secret shared with Multica for lock-pin receipts R1/R2 (CHE-7062); unset = doop issues no receipt */
  DOOP_PIN_SECRET: str({ default: undefined }),
  REQUIRE_EMAIL_VERIFICATION: bool({ default: true }),
  OIDC_ISSUER: str({ default: undefined }),
  OIDC_CLIENT_ID: str({ default: undefined }),
  OIDC_CLIENT_SECRET: str({ default: undefined }),
  OIDC_SCOPES: str({ default: undefined }),
  OIDC_PROVIDER_NAME: str({ default: undefined }),
  GOOGLE_CLIENT_ID: str({ default: undefined }),
  GOOGLE_CLIENT_SECRET: str({ default: undefined }),
  MICROSOFT_CLIENT_ID: str({ default: undefined }),
  MICROSOFT_CLIENT_SECRET: str({ default: undefined }),
  MICROSOFT_TENANT_ID: str({ default: 'common' }),
  GITHUB_CLIENT_ID: str({ default: undefined }),
  GITHUB_CLIENT_SECRET: str({ default: undefined }),
  APPLE_CLIENT_ID: str({ default: undefined }),
  APPLE_CLIENT_SECRET: str({ default: undefined }),
  APPLE_APP_BUNDLE_IDENTIFIER: str({ default: undefined }),
  APPLE_JWKS_URL: str({ default: 'https://appleid.apple.com/auth/keys' }),

  /* --------------------------------------------------------- email */
  SMTP_HOST: str({ default: undefined }),
  SMTP_PORT: port({ default: 587 }),
  SMTP_USER: str({ default: undefined }),
  SMTP_PASS: str({ default: undefined }),
  SMTP_SECURE: bool({ default: false }),
  EMAIL_FROM: str({ default: 'doop <no-reply@localhost>' }),
  /** where the app's Feedback button sends a person's note; unset = no button */
  FEEDBACK_EMAIL: str({ default: undefined }),

  /* ------------------------------------------------------ webhooks */
  WEBHOOK_ALLOW_PRIVATE_URLS: bool({ default: false }),

  /* ------------------------------------------------ resident agents */
  DOOP_AGENT_PROVIDER: str({ choices: ['anthropic', 'azure', 'mistral'], default: 'anthropic' }),
  ANTHROPIC_API_KEY: str({ default: undefined }),
  /* Mistral La Plateforme key for the free tier when DOOP_AGENT_PROVIDER=mistral */
  MISTRAL_API_KEY: str({ default: undefined }),
  AZURE_OPENAI_ENDPOINT: str({ default: undefined }),
  AZURE_OPENAI_API_KEY: str({ default: undefined }),
  AZURE_OPENAI_DEPLOYMENT: str({ default: undefined }),
  AZURE_OPENAI_API_VERSION: str({ default: undefined }),
  AZURE_OPENAI_REASONING_EFFORT: str({ default: undefined }),
  RESIDENT_TASK_LIMIT: nonNegativeInt({ default: 0 }),
  /* incident kill switch: a frame write stops pushing a changed main into every
     other frame synchronously (each catches up on its own next write) */
  DOOP_DEFER_COMPONENT_PROPAGATION: bool({ default: false }),
  /* temporary kill switch: false stores every frame with its component stylesheets and
     token block written in, as before lean storage, and token changes rewrite frames again.
     Reads compose either way (server/frameCompose.ts). To be removed once lean storage
     has run in production */
  DOOP_LEAN_FRAME_STORAGE: bool({ default: true }),
  /* temporary kill switch: false stores every frame with its component instances written
     out in full again, as before compact storage, so a change to a component's markup
     rewrites the loaded frames using it. Reads expand either way, whatever mix of the two
     forms the database holds (server/frameRest.ts). To be removed once compact storage
     has run in production */
  DOOP_COMPACT_FRAME_STORAGE: bool({ default: true }),
  /* for tests: serve POST /test/settle-writes, so a test awaits the database writes the
     server has waiting instead of sleeping past their debounce, shut down on a `shutdown`
     message over an IPC channel the way SIGTERM shuts it down, and, outside production,
     serve GET /test/mail, the mail sent to an address, links and all (server/index.ts) */
  DOOP_TEST_HOOKS: bool({ default: false }),
  /* what one operation (a request, a tool call, one frame of the propagation queue) may
     hand the component engine's HTML parser, and how long it may spend in it
     (server/workBudget.ts); 0 lifts a limit */
  DOOP_WORK_BUDGET_PARSE_MB: nonNegativeInt({ default: 96 }),
  DOOP_WORK_BUDGET_MS: nonNegativeInt({ default: 2000 }),
  /* the commit and its commit time the image was built from (image.yml build args), shown by /api/version; empty
     outside an image */
  DOOP_REVISION: str({ default: '' }),
  DOOP_COMMIT_TIME: str({ default: '' }),
  /* the fork build stamp YYYYMMDD-HHMM (ICT), computed once by image.yml (scripts/build-stamp.mjs); never restamped.
     Only for runs without an image stamp (/app/BUILD wins over it) */
  DOOP_BUILD: str({ default: '' }),
  /* what a store write outside any write boundary does (server/journal.ts): nothing, a
     logged line per kind of write, or a thrown error. Unset: 'warn' in development, 'off'
     in production and under test (the integration harness sets 'throw'). */
  DOOP_WRITE_BOUNDARY: str({ choices: ['', 'off', 'warn', 'throw'], default: '' }),
  /* the stall watchdog (server/stallWatchdog.ts): a watcher thread logs the operations in
     flight once the event loop has not answered for STALL_LOG_MS, and ends the process
     (for the supervisor to restart it) after STALL_EXIT_MS; an operation that took
     SLOW_OP_LOG_MS is logged when it finishes. 0 switches one off. The exit is off
     outside production, where a debugger's breakpoint looks exactly like a stall. */
  STALL_LOG_MS: nonNegativeInt({ default: 5000 }),
  STALL_EXIT_MS: nonNegativeInt({ default: 60_000, devDefault: 0 }),
  SLOW_OP_LOG_MS: nonNegativeInt({ default: 2000 }),
  /* bounds the whole shutdown, including pending writes and closing PGlite.
     The platform's stop grace must be above this. */
  SHUTDOWN_LIMIT_MS: positiveInt({ default: 15_000 }),
  DOOP_AGENT_MODEL: str({ default: 'claude-opus-5-5' }),
  DOOP_DISTILL_MODEL: str({ default: 'claude-haiku-5-5' }),
  DOOP_AGENT_OPENAI_MODEL: str({ default: 'gpt-6.2-sol' }),
  DOOP_AGENT_OPENAI_EFFORT: str({ default: 'medium' }),
  DOOP_AGENT_OPENROUTER_MODEL: str({ default: DEFAULT_OPENROUTER_MODEL }),
  DOOP_AGENT_GEMINI_MODEL: str({ default: DEFAULT_GEMINI_MODEL }),
  DOOP_AGENT_DEEPSEEK_MODEL: str({ default: DEFAULT_DEEPSEEK_MODEL }),
  DOOP_AGENT_KIMI_MODEL: str({ default: DEFAULT_KIMI_MODEL }),
  DOOP_AGENT_KIMI_CODE_MODEL: str({ default: DEFAULT_KIMI_CODE_MODEL }),
  DOOP_AGENT_MISTRAL_MODEL: str({ default: DEFAULT_MISTRAL_MODEL }),
  /* JSON; parsed and shape-checked where it is used so a parse error never
     echoes the worker secrets it contains */
  DOOP_GEMINI_CLOUD_WORKERS: str({ default: undefined }),
  CHATGPT_CONNECT_DISABLED: bool({ default: false }),
  CHATGPT_OAUTH_ISSUER: origin({ default: 'https://auth.openai.com' }),
  CHATGPT_OAUTH_CLIENT_ID: str({ default: 'app_EMoamEEZ73f0CkXaXp7hrann' }),
  CHATGPT_OAUTH_REDIRECT_URI: str({ default: 'http://localhost:1455/auth/callback' }),
  CHATGPT_OAUTH_CALLBACK_PORT: port({ default: 1455 }),
  CHATGPT_AUTH_USER_AGENT: str({ default: 'doop/0.1 (+https://doop.design)' }),
  CHATGPT_DEVICE_URL: str({ default: undefined }),
  /* Le Chat subscriptions (kind 'mistral-sub'): OIDC against Mistral's Hydra
     issuer, with the Mistral Vibe CLI's public client by default until
     Mistral issues Doop its own — the same arrangement the ChatGPT flow has
     with the Codex CLI's client. The browser sign-in redirects to a loopback
     port; 8766 is the one the Vibe client has registered. */
  MISTRAL_OAUTH_ISSUER: origin({ default: 'https://auth.mistral.ai' }),
  /* the Mistral Vibe CLI's public OIDC client; overridable if Mistral ever
     issues Doop its own */
  MISTRAL_OAUTH_CLIENT_ID: str({ default: '829da7e7-628f-4795-829a-8cca609c76d4' }),
  /* pin a workspace other than the first the account belongs to */
  MISTRAL_OAUTH_WORKSPACE_ID: str({ default: undefined }),
  MISTRAL_OAUTH_REDIRECT_URI: str({ default: 'http://127.0.0.1:8766/callback' }),
  MISTRAL_OAUTH_CALLBACK_PORT: port({ default: 8766 }),
  CHATGPT_RESPONSES_URL: str({ default: 'https://chatgpt.com/backend-api/codex/responses' }),
  /* the Codex backend's model catalog; it answers for a Codex CLI version it
     knows, so the pin moves with the CLI releases */
  CHATGPT_MODELS_URL: str({ default: 'https://chatgpt.com/backend-api/codex/models' }),
  CHATGPT_CODEX_CLIENT_VERSION: str({ default: '0.171.0' }),
  CHATGPT_ORIGINATOR: str({ default: 'codex_cli_rs' }),
  OPENAI_RESPONSES_URL: str({ default: 'https://api.openai.com/v1/responses' }),
  OPENAI_IMAGES_URL: str({ default: 'https://api.openai.com/v1/images/generations' }),
  OPENAI_MODELS_URL: str({ default: 'https://api.openai.com/v1/models' }),
  OPENROUTER_CHAT_URL: str({ default: 'https://openrouter.ai/api/v1/chat/completions' }),
  GEMINI_OPENAI_CHAT_URL: str({
    default: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  }),
  DEEPSEEK_CHAT_URL: str({ default: 'https://api.deepseek.com/chat/completions' }),
  /* Moonshot's international platform; keys from platform.moonshot.cn need
     https://api.moonshot.cn/v1/chat/completions */
  KIMI_CHAT_URL: str({ default: 'https://api.moonshot.ai/v1/chat/completions' }),
  /* Kimi Code, a membership's coding quota; China's is
     https://api.kimi.com/coding/v1/chat/completions */
  KIMI_CODE_CHAT_URL: str({ default: 'https://api.kimi.ai/coding/v1/chat/completions' }),
  MISTRAL_CHAT_URL: str({ default: 'https://api.mistral.ai/v1/chat/completions' }),
  /* the management API the sign-in's tenant discovery reads */
  MISTRAL_API_URL: str({ default: 'https://api.mistral.ai/v1' }),
  /* custom providers (Settings → Doop Agent → Custom provider): any OpenAI-
     or Anthropic-compatible endpoint a person names. Off switches the feature
     off and takes existing ones out of use. Their URLs are user input, so they
     are reached only over public addresses unless PRIVATE_HOSTS is on, for a
     self-hosted instance whose models run on its own network */
  DOOP_CUSTOM_PROVIDERS: bool({ default: true }),
  /* RC-503: the Build button. Both must be set, and the flag stays off until RC-549 (mount code can act as the
     viewer) is solved. The key is what the builder on another machine presents to take jobs and report them */
  DOOP_SCREEN_BUILDS: bool({ default: false }),
  DOOP_BUILD_POLLER_KEY: secret(32)({ default: undefined }),
  /* how often GitHub is asked for new commits on branches people asked to build (RC-647) */
  DOOP_BUILD_WATCH_MS: positiveInt({ default: 60_000 }),
  DOOP_CUSTOM_PROVIDER_PRIVATE_HOSTS: bool({ default: false }),

  /* ------------------------------------------------ image generation */
  OPENAI_API_KEY: str({ default: undefined }),
  GEMINI_API_KEY: str({ default: undefined }),
  ARK_API_KEY: str({ default: undefined }),
  ARK_IMAGES_URL: str({ default: 'https://ark.ap-southeast.bytepluses.com/api/v3/images/generations' }),
  GEMINI_MODELS_URL: str({ default: 'https://generativelanguage.googleapis.com/v1beta/models' }),
  DOOP_IMAGE_MODEL: str({ default: 'gpt-image-2' }),
  DOOP_IMAGE_ROUTER_MODEL: str({ default: undefined }),

  /* ------------------------------------------------------ integrations */
  META_APP_ID: str({ default: undefined }),
  META_APP_SECRET: str({ default: undefined }),
  LINEAR_CLIENT_ID: str({ default: undefined }),
  LINEAR_CLIENT_SECRET: str({ default: undefined }),
  LINEAR_WEBHOOK_SECRET: str({ default: undefined }),
  /* Multica: lists the runs of a page's bound issue (GET /api/canvases/:id/pages/:pageId/runs) */
  MULTICA_API_URL: str({ default: undefined }),
  MULTICA_API_TOKEN: str({ default: undefined }),
  MULTICA_WORKSPACE_ID: str({ default: undefined }),
  MULTICA_WEB_URL: str({ default: undefined }),
  /* G4: the bearer token Multica sends to GET /api/service/design-attestations/:id; unset = route answers 503 */
  DOOP_ATTESTATION_READ_TOKEN: secret(32)({ default: undefined }),
  /* CHE-12850: origin of the mount host (e.g. http://x99:18900) that /api/mounts/* proxies to;
     unset = the route answers 404 `mounts not configured`. CHE-12866: MCP `verify_mount_compile` posts to
     `${MOUNT_UPSTREAM_URL}/compile-check` too, and unset fails closed there as well */
  MOUNT_UPSTREAM_URL: origin({ default: undefined }),
  /* Staging only. A private, revision-bound FC001 atlas manifest. Unset disables the first-document path. */
  DOOP_FC001_OVERVIEW_FILE: trimmed({ default: undefined }),
  /* time to first byte, and idle time between bytes, before the mount proxy answers 502 */
  MOUNT_UPSTREAM_TIMEOUT_MS: int(1)({ default: 30_000 }),
  /* the same bound for POST /api/mounts/compile-check, where a Gradle compile can stay silent for over a minute;
     MCP `verify_mount_compile` waits this long for its verdict */
  MOUNT_COMPILE_TIMEOUT_MS: int(1)({ default: 90_000 }),
  /* the upstream's bearer token for POST /compile-check and /format (its MOUNT_COMPILE_TOKEN): sent by the MCP tools
     `verify_mount_compile` and `format_mount_code` and injected by the mount proxy on those routes only. A secret: never logged, never forwarded to the browser */
  MOUNT_COMPILE_TOKEN: trimmed({ default: undefined }),
  /* CHE-12866: extra MCP tool names (comma-separated) the compile gate is also registered under, set by the deployment
     that exposes it to an integration's skills; none by default, so the repo carries no integration-specific name */
  MOUNT_COMPILE_TOOL_NAMES: str({ default: '' }),
  LINEAR_API_URL: str({ default: 'https://api.linear.app/graphql' }),
  LINEAR_TOKEN_URL: str({ default: 'https://api.linear.app/oauth/token' }),
  SLACK_CLIENT_ID: str({ default: undefined }),
  SLACK_CLIENT_SECRET: str({ default: undefined }),
  SLACK_SIGNING_SECRET: str({ default: undefined }),
  SLACK_API_URL: str({ default: 'https://slack.com/api' }),
  GITHUB_APP_ID: str({ default: undefined }),
  GITHUB_APP_SLUG: str({ default: undefined }),
  GITHUB_APP_CLIENT_ID: str({ default: undefined }),
  GITHUB_APP_CLIENT_SECRET: str({ default: undefined }),
  GITHUB_APP_PRIVATE_KEY: str({ default: undefined }),
  GITHUB_COMPOSE_SAVE_REPO: str({ default: undefined }),
  GITHUB_API_URL: origin({ default: 'https://api.github.com' }),
  GITHUB_OAUTH_TOKEN_URL: str({ default: 'https://github.com/login/oauth/access_token' }),
  PEXELS_API_KEY: str({ default: undefined }),
  /* an Iconify API of our own (github.com/iconify/api), asked in place of api.iconify.design */
  ICONIFY_API_URL: origin({ default: undefined }),
  /* sent to ICONIFY_API_URL as `Authorization: Bearer …`, for a proxy in front of it that admits only Doop */
  ICONIFY_API_KEY: str({ default: undefined }),
  BRANDFETCH_CLIENT_ID: str({ default: undefined }),
  ONEPAGELOVE_API_KEY: str({ default: undefined }),
  CONTEXT_DEV_API_KEY: str({ default: undefined }),

  /* ------------------------------------------------- object storage */
  BUCKET: str({ default: undefined }),
  ACCESS_KEY_ID: str({ default: undefined }),
  SECRET_ACCESS_KEY: str({ default: undefined }),
  ENDPOINT: str({ default: undefined }),
  REGION: str({ default: 'auto' }),

  /* -------------------------------------------------------- billing */
  STRIPE_SECRET_KEY: str({ default: undefined }),
  STRIPE_WEBHOOK_SECRET: str({ default: undefined }),
  STRIPE_PRICE_TEAM_MONTHLY: str({ default: undefined }),
  STRIPE_PRICE_TEAM_YEARLY: str({ default: undefined }),

  /* ---------------------------------------------------- screenshots */
  CHROME_PATH: str({ default: undefined }),
  CHROME_NO_SANDBOX: bool({ default: false }),
  /* pages the shared Chromium renders at once (renderBrowser.ts) */
  RENDER_CONCURRENCY: nonNegativeInt({ default: 4 }),
  /* close the local Chromium once it has had no page open this long, so an
     idle server does not hold its memory; 0 keeps it running */
  RENDER_IDLE_CLOSE_MS: nonNegativeInt({ default: 2 * 60_000 }),
  /* a remote Chrome over the DevTools protocol instead of the local one
     (Cloudflare Browser Run, browserless, a renderer service) */
  REMOTE_BROWSER_URL: str({ default: undefined }),
  REMOTE_BROWSER_TOKEN: str({ default: undefined }),
  /* the remote browser cannot reach this server's private network (a hosted
     provider such as Cloudflare): it may fetch public URLs itself instead of
     through the DNS-pinned proxy. Never set it for a self-hosted renderer */
  REMOTE_BROWSER_ISOLATED: bool({ default: false }),

  /* ------------------------------------------------------ analytics */
  POSTHOG_KEY: str({ default: undefined }),
  VITE_POSTHOG_KEY: str({ default: undefined }),
  POSTHOG_INGEST_HOST: origin({ default: 'https://us.i.posthog.com' }),
  POSTHOG_ASSETS_HOST: origin({ default: 'https://us-assets.i.posthog.com' }),

  /* ---------------------------------------------------- backgrounds */
  BACKGROUNDS_ORIGIN: origin({ default: undefined }),

  /* ----------------------------------------------- external renderer */
  EXTERNAL_RENDERER_URL: str({ default: undefined }),
  EXTERNAL_RENDERER_ALLOWED_HOSTS: list({ default: [] }),

  /* ---------------------------------------------------- MCP behaviour */
  /* 0 = tool results carry no piggybacked task feedback; get_feedback still claims it */
  DOOP_MCP_FEEDBACK_PIGGYBACK: bool({ default: true }),
  /* 1 = set_frame_html needs expected_updated_at and append_frame_html is refused (no streaming) */
  DOOP_MCP_REQUIRE_FENCE: bool({ default: false }),

  /* ---------------------------------------------------- rate limits */
  CANVAS_VIEW_ORIGIN: origin({ default: undefined }),
  MCP_UPLOADS_PER_MIN: perMinute({ default: 15 }),
  MCP_SEARCHES_PER_MIN: perMinute({ default: 12 }),
  MCP_GENERATIONS_PER_MIN: perMinute({ default: 6 }),
  MCP_IMPORTS_PER_MIN: perMinute({ default: 5 }),
  SYNC_INGESTS_PER_MIN: perMinute({ default: 30 }),
  PREVIEW_RENDERS_PER_MIN: perMinute({ default: 12 }),
  /* image descriptions (server/imageDescriptions.ts): a day's budget per
     canvas, and how many describe calls run at once */
  DESCRIBE_PER_CANVAS_PER_DAY: nonNegativeInt({ default: 200 }),
  DESCRIBE_CONCURRENCY: perMinute({ default: 2 }),
  DESCRIBE_RETRY_MS: nonNegativeInt({ default: 30_000 }),
  /* how long a canvas nobody uses keeps its frame HTML in memory (store.ts) */
  CANVAS_IDLE_MS: nonNegativeInt({ default: 10 * 60_000 }),
  /* how often the server logs its memory and what it has loaded (server/memoryLog.ts); 0 never,
     the default outside production */
  MEMORY_LOG_MS: nonNegativeInt({ default: 5 * 60_000, devDefault: 0 }),
  SYNC_PAGE_INTERVAL_MS: nonNegativeInt({ default: 30_000 }),
  SYNC_FREEZE_MS: nonNegativeInt({ default: 15 * 60_000 }),

  /* ------------------------------------------------------- iOS push */
  DOOP_APNS_TEAM_ID: str({ default: undefined }),
  DOOP_APNS_KEY_ID: str({ default: undefined }),
  DOOP_APNS_PRIVATE_KEY: str({ default: undefined }),
  DOOP_APNS_BUNDLE_ID: str({ default: 'design.doop.ios' }),
}

/** Every declared variable name, for the .env.example coverage test. */
export const ENV_KEYS: readonly string[] = Object.keys(schema)

/* ------------------------------------------------------------------ */
/* parsing                                                             */
/* ------------------------------------------------------------------ */

/** A variable set to the empty string (`X=` in a .env file, an empty
 *  compose `environment:` entry) means unset, not "the empty string":
 *  it takes the default like a missing variable would. */
function presentVars(source: NodeJS.ProcessEnv): Record<string, string> {
  const present: Record<string, string> = {}
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value.trim() !== '') present[key] = value
  }
  return present
}

/** Throws one error naming every bad variable, instead of envalid's default
 *  of printing and calling process.exit — an exception carries the message
 *  through tests and through whatever supervises the server process. */
function reporter({ errors }: ReporterOptions<unknown>): void {
  const lines = Object.entries(errors).map(([key, error]) => {
    if (!(error instanceof Error)) return `  ${key}: invalid`
    if (error instanceof EnvMissingError) return `  ${key}: missing${error.message ? ` (${error.message})` : ''}`
    return `  ${key}: ${error.message}`
  })
  if (lines.length) throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`)
}

function parse() {
  const source = presentVars(process.env)
  /* envalid applies devDefault only when NODE_ENV is explicitly set to
     something other than production; doop treats an unset NODE_ENV as
     development (bun run dev, the test harness), so say so */
  source.NODE_ENV ??= 'development'
  const parsed = cleanEnv(source, schema, { reporter })
  /* the stall line names what is in flight before the process is ended: a log threshold
     above the exit threshold would be a line nobody gets to read first */
  if (parsed.STALL_LOG_MS > 0 && parsed.STALL_EXIT_MS > 0 && parsed.STALL_LOG_MS > parsed.STALL_EXIT_MS)
    throw new Error(
      `Invalid environment configuration:\n  STALL_LOG_MS: ${parsed.STALL_LOG_MS} is greater than STALL_EXIT_MS (${parsed.STALL_EXIT_MS}); the log threshold must come first`,
    )
  return parsed
}

export type Env = ReturnType<typeof parse>

/* `let` so reloadEnv can swap the snapshot; ESM live bindings mean every
   importer sees the new one. Nothing outside this file assigns it. */
export let env: Env = parse()

/** Windows browser install roots: both Program Files directories and the current user's LocalAppData. */
export function windowsBrowserDirectories(): string[] {
  return [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(
    (dir): dir is string => !!dir,
  )
}

/** Re-read process.env. For tests that change a variable after import;
 *  the server itself parses once at boot. */
export function reloadEnv(): void {
  env = parse()
}
