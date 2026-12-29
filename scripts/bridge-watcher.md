# Doop wiring watcher

Run one watcher for a new, private sample canvas. This is the sole consumer of
that canvas's Doop comment-event queue. It acknowledges all events on the bound
canvas, including unrelated comments and events before cutover. Bind a canvas
reserved for this service. Use a Multica issue shared with the same audience as
the canvas and dedicated credentials restricted to the sample resources. The
Multica identity needs to list agents, comment on the issue and invoke the
selected agent. The selected agent needs Doop access to read and resolve the
sample thread.

Example JSON configuration with synthetic values:

```json
{
  "doopUrl": "https://doop.example.com",
  "canvasId": "SampleCanvas",
  "workspaceId": "00000000-0000-0000-0000-000000000001",
  "issueId": "00000000-0000-0000-0000-000000000002",
  "authorIds": ["SampleDoopAccountId"],
  "agents": {
    "Sample-Coder": "00000000-0000-0000-0000-000000000003"
  },
  "startAt": "2027-01-01T00:00:00Z"
}
```

Set `startAt` to the planned UTC cutover. Include only Doop users authorized to
request code changes on the bound issue. Agent aliases must be unique and
distinct from resident Doop roles on the canvas. The picker shows configured
agents that Multica currently lists as bound to a runtime and unarchived.
Multica's dispatch response supplies the final admission decision.

Use the Node version pinned by `.node-version` and a Multica CLI that supports
`issue comment add --idempotency-key`. Provide the absolute CLI executable path
in `MULTICA_CLI_PATH`, use the approved Multica service credentials and
`MULTICA_SERVER_URL`, and inject a Doop agent key via `DOOP_WATCHER_KEY`. The key
owner needs comment access on the canvas. Run this command from a private,
writable service directory for the temporary Multica comment body:

```sh
node /path/to/doop/scripts/bridge-watcher.mjs /path/to/sample-binding.json
```

Before enabling the service, have the host operator verify the exact command,
host, accounts, canvas sharing, issue visibility and exclusive queue ownership.
Keep the service identity and binding stable while requests are in flight.
Multica scopes the retry key to the posting identity. Restarts reuse the same
key. If Multica replays a saved comment without a dispatch receipt, check that
comment's agent run in Multica before asking the user to send a new request.

To verify on live, open the private sample canvas in a browser, select the
configured agent, insert a sample component and click **Wire with Agent**.
Check that Multica starts the selected agent for that exact Doop comment. Verify
the node remains Unwired until the agent resolves the thread after confirming
the source change, then capture **Wired**. Keep the canvas and run links together
in the proof. To roll back, stop the watcher. Doop marks the bridge stale after
two minutes. Existing comments and agent runs remain available for reconciliation.
