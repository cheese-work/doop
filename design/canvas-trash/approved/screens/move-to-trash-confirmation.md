# Move to Trash confirmation

[Source frame](https://doop.congvc.dev/c/TgQKWNP_e3/proto?frame=4TvXcYyJYA)

## Purpose

Confirm the named canvas will move to Trash and temporarily close access.

## UX reasoning

The confirmation is warranted because collaborators lose access. The named action distinguishes a recoverable move from permanent deletion.

## UI reasoning

Use the existing confirmation pattern and the same wording as PR #408.

## Ergonomics

Keep both actions at least 44 px. Place Cancel before Move to Trash on each width.

## States

Cancel leaves the canvas in Home. Confirm removes it and shows Undo. A request error keeps the canvas available and shows recovery feedback.

## Motion

Dialog and resulting state appear instantly in the prototype.

## Accessibility

Label the alert dialog with its title and description. Product focus starts on Cancel, stays inside, and returns appropriately on cancel.
