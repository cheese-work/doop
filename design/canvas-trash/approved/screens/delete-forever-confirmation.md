# Delete forever confirmation

[Source frame](https://doop.congvc.dev/c/TgQKWNP_e3/proto?frame=4etRKL2toR)

## Purpose

Confirm deletion of the named canvas and everything in it.

## UX reasoning

Use a protected confirmation because purging is irreversible. Cancel keeps the current item in Trash.

## UI reasoning

The title names the canvas. Body copy states the consequence. Reserve the filled destructive treatment for confirmation.

## Ergonomics

Cancel comes first. Both actions have 44 px targets. Wrap under narrow or enlarged text.

## States

Cancel or Escape returns to Trash. Successful deletion empties the list in this sample. A failure leaves the item available for retry.

## Motion

The scrim and dialog appear instantly. Reduced motion uses the same progression.

## Accessibility

Use a named alert dialog. Product focus starts on Cancel and remains within the dialog until dismissal.
