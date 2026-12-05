/** The "Agent keys" pane of /settings: minting and revoking MCP bearer keys. */
export const agentKeys = {
  loadFailed: 'Your keys could not be loaded',
  createFailed: 'That key could not be created',
  revokeFailed: 'That key could not be revoked',

  title: 'Agent keys',
  description:
    'Bearer credentials for the MCP endpoint, for agents that cannot open a browser to sign in — a Mastra workflow, n8n, CI. A key acts as you: everything it designs is attributed to you, and it reaches exactly the canvases you can. Revoking cuts it off immediately.',
  newKeyRow: 'New key',
  creating: 'Creating…',
  createKey: 'Create key',
  namePlaceholder: 'What will use it, e.g. mastra-prod',
  nameAria: 'Agent key name',

  yourNewKey: 'Your new key',
  copyNow: 'Copy it now — it is shown once and stored hashed.',
  headlessConfigLabel: 'MCP config for a headless client',

  revokeAria: 'Revoke {name}',
  revoke: 'Revoke',
  createdLastUsed: 'created {created} · last used {used}',
  createdNeverUsed: 'created {created} · never used',
  noKeysRow: 'No keys yet',
  noKeysNote: 'Interactive clients (Claude Code, Codex) don’t need one — they sign in with OAuth.',

  revokeConfirmTitle: 'Revoke “{name}”?',
  revokeConfirmDescription: 'Agents using it lose access immediately.',
  revokeConfirm: 'Revoke key',

  connectedTitle: 'Connected agents',
  connectedDescription:
    'Agents you signed in through the browser, such as Claude Code, Codex or Cursor. Each one acts as you until it is disconnected. Disconnecting signs it out at once; it can connect again by asking you to approve it.',
  connectedLoadFailed: 'Your connected agents could not be loaded',
  connectedDisconnectFailed: 'That agent could not be disconnected',
  connectedUsed: 'connected {connected} · last used {used}',
  disconnect: 'Disconnect',
  disconnectAria: 'Disconnect {name}',
  noConnectedRow: 'None connected',
  noConnectedNote: 'An agent shows up here once you approve it in the browser.',
  disconnectConfirmTitle: 'Disconnect “{name}”?',
  disconnectConfirmDescription:
    'Its access and refresh tokens stop working immediately. To use it again, connect it again and approve it.',
  disconnectConfirm: 'Disconnect',
} as const
