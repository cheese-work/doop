# Empty Trash

[Source frame](https://doop.congvc.dev/c/TgQKWNP_e3/proto?frame=iCNdBf-LIp)

## Purpose

Confirm there are no eligible deleted canvases to show.

## UX reasoning

A uses the same toolbar toggle back to Home. B keeps the labeled All canvases route in view.

## UI reasoning

Keep the page title and navigation visible with the product’s empty-state copy.

## Ergonomics

Phone navigation stays labeled in B and supports 44 px targets in both directions.

## States

Empty on first visit or after the final row is restored or deleted. Loading or failure has its own treatment.

## Motion

Show the empty state immediately after success is confirmed.

## Accessibility

Announce the empty state politely. Move focus to the heading or next valid control when the last row is removed.
