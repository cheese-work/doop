# Multica integration for design checks

G3 (`check_design_completeness`) reads requirements and the issue identifier from the Multica issue bound to the page. Configure the running doop server with these settings:

| Setting                | Requirement source and Design URL sync                                                                  | Page runs and G2 comments                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `MULTICA_API_URL`      | Required. Multica API origin reachable from the running app container; doop appends `/api/...`.         | Required.                                                     |
| `MULTICA_API_TOKEN`    | Required server-side secret, authorized to read the workspace and routes below. Never commit its value. | Required for the corresponding reads.                         |
| `MULTICA_WORKSPACE_ID` | Required workspace UUID, sent in `X-Workspace-ID`.                                                      | Required.                                                     |
| `MULTICA_WEB_URL`      | Optional.                                                                                               | Required: web origin plus workspace slug, used for run links. |

The requirement source reads `GET /api/issues/:id` and `GET /api/issues/:id/comments` with a bearer token and a 10-second timeout. The issue must contain a nonempty `identifier`; its description must be a string or null. Comments must be a complete array with string `id`, `author_type` and `content` fields and no withheld bodies. Errors or unexpected responses fail closed.

Design URL sync uses the same three required settings. It reads `GET /api/properties` and paged `GET /api/issues` filtered by the Design URL property and workspace. It requires exactly one active URL property named `Design` or `Design url`. A failed or partial read leaves existing links unchanged. Page runs read `GET /api/issues/:id/task-runs`; G2 confirmation reads issue comments. These readers require all four settings.

## Binding and verification

A member can bind a page to an issue UUID via the page issue link. Server-side Design URL sync can also bind an unambiguous issue Design URL to a page; it never replaces a member link. A CHE key in a page title, or a locally drawn Motion frame, does not create a binding. The authoritative issue identifier returned by Multica names the visible `<ISSUE-KEY> · motion` frame on the Motion page.

If G3 reports `req_not_checked`, check the three server settings and the page binding. If it reports `req_source_unavailable`, check container-to-API connectivity, token access, workspace, and the response shapes above. `motion_page_missing` with an unresolved key can have the same causes; check the binding and requirement source before renaming a frame. Do not expose the token while troubleshooting.

Run the completeness check again after correcting the source and binding. An unread requirement source keeps `complete: false` and an attestation from being current. A readable source alone does not guarantee completion: the ledger, motion specification and all other G3 checks must also pass.
