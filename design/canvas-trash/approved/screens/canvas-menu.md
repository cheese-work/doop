# Canvas menu

[Source frame](https://doop.congvc.dev/c/TgQKWNP_e3/proto?frame=h7LPvKMOom)

## Purpose

Open a canvas’s Move to Trash command.

## UX reasoning

Keep the action on the canvas. The prototype exposes the Trash action from the existing menu so the review stays on the affected path.

## UI reasoning

Use the same wording and trash icon as frame Trash.

## Ergonomics

Anchor below the trigger and shift left from the tile’s right edge. The menu item has a 44 px target.

## States

Default, hover and focus. Hide the action when the account lacks permission.

## Motion

Open instantly. Escape dismisses the overlay.

## Accessibility

Use a named trigger. The product menu should send focus to its first item and back to the trigger on close.
