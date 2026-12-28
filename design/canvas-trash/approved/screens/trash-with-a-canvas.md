# Trash with a canvas

[Source frame](https://doop.congvc.dev/c/TgQKWNP_e3/proto?frame=sMEzWTBQy3)

## Purpose

Identify the deleted canvas and restore it or open permanent deletion.

## UX reasoning

Show the deleter and time with the name. A mirrors #408’s row actions. B leads with Restore and gives the destructive action quieter placement.

## UI reasoning

A uses Home’s full content width. B limits the reading measure and uses separate lines for deleter and timestamp.

## Ergonomics

Adjacent 44 px action targets stay on one row where space allows. On phone, actions wrap under the audit details.

## States

Populated, empty, loading, offline, and failed requests. Signed-in owner/workspace-admin rules govern eligible rows and actions.

## Motion

Instant entry, row removal, and confirmation. Reduced motion retains every state change.

## Accessibility

Use a semantic list and time element. Include canvas identity in action names. Use visible focus and a live announcement after mutation.
