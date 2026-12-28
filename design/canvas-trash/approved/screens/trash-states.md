# Trash states

[Source frame](https://doop.congvc.dev/c/TgQKWNP_e3/proto?frame=psd_YG4YSY)

## Purpose

Show how Home and Trash respond while an action runs or when it fails.

## UX reasoning

Keep the canvas in its last confirmed location. Retry the same action and keep the delete confirmation open on failure.

## UI reasoning

Use a skeleton for list loading. Keep controls in place while a request runs. Name the action and the recovery on failure.

## Ergonomics

Retry and adjacent actions are 44 px. Phone states keep text and actions in reading order.

## States

List loading, load error, offline, pending Restore and Delete forever, plus action-specific errors for Restore, Delete forever and Move to Trash.

## Motion

Skeleton is static. Reduced motion preserves the same copy and geometry.

## Accessibility

Announce pending status politely and failures immediately. Disable affected actions during requests and return focus to recovery on failure.
