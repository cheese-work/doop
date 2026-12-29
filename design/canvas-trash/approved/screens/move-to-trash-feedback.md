# Move to Trash feedback

[Source frame](https://doop.congvc.dev/c/TgQKWNP_e3/proto?frame=be5aDba2LY)

## Purpose

Confirm the move and offer immediate Undo.

## UX reasoning

Undo restores the same canvas. Opening Trash remains a way to restore it after the PR’s eight-second Undo window.

## UI reasoning

A matches the short toast copy. B names the canvas so feedback stays clear after its tile disappears.

## Ergonomics

Dock the toast at the lower edge with a generous Undo target on both widths.

## States

Move succeeded, Undo, and update failure. Preview keeps Undo visible for inspection.

## Motion

The preview is instant. In product, announce before any optional opacity transition and provide the same feedback under reduced motion.

## Accessibility

Announce the message politely without taking focus. Keep Restore available from Trash after the toast expires.
