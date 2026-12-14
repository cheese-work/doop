Draft PR: https://github.com/cheese-work/doop/pull/237 (base `cheese/main`, head `92092ce5`).

**Built**

- mounts proxy route behind the session gate. `MOUNT_UPSTREAM_URL` unset → 404 `{"error":"mounts not configured"}`; unauthenticated → 401; traversal, `//`, backslash, `://`, double encoding → 400 before any upstream call; Range/206, `Content-Range`, `Accept-Ranges`, `Content-Type`, `Content-Encoding` passed through undecoded; POST body forwarded; session cookie never sent upstream; 502 JSON on failure or upstream redirect; 30s bound (`MOUNT_UPSTREAM_TIMEOUT_MS`) on time-to-first-byte and idle, so long videos are not cut off.
- MCPB build: `DOOP_MCP_DEFAULT_URL` patches `server_url.default` inside the archive only (https, or http on localhost); the tracked manifest is untouched. Added `DOOP_MCPB_OUTPUT` so the test does not race `public/`.

**Proof (observed)**

- vitest on the two new test files plus the env test → 3 files, 22 tests passed (real server + real upstream, no mocks). The extension test was red before the build change.
- `npx tsgo --noEmit`, `npx oxlint --type-aware --deny-warnings`, `npx eslint . --max-warnings 0` → exit 0. `npm run build` → built (bun 1.3.10 via npx; the host has no `bun`).

**Not run:** the existing Claude extension test (needs `bun` on PATH; untouched), the full suite, any deploy. Env values for C00 are in the PR description.
