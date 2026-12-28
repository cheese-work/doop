# Home

[Source frame](https://doop.congvc.dev/c/TgQKWNP_e3/proto?frame=YU1PJi51vL)

## Purpose

Find Trash and move a canvas out of Home when access should stop.

## UX reasoning

A uses the PR toolbar toggle. B gives Trash a persistent label in Home navigation. Both keep the canvas menu as the start for moving a canvas.

## UI reasoning

The existing Doop Home shell carries the entry. The tile name identifies the canvas before a user opens its menu.

## Ergonomics

Use 44 px targets. On phone, B puts the labeled link in the first content row and keeps the rail closed.

## States

Home with content, menu open, moved canvas removed. The same destination also has an empty state.

## Motion

Navigation is instant. The menu is an anchored overlay.

## Accessibility

Icon-only controls have accessible names. Keep focus visible and return it to the tile trigger on dismissal.
