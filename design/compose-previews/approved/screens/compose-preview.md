# Direction A · Compose preview

[Source screen doc](https://doop.design/c/JQmO0HcJLF?frame=Y35ganfynd)

## Purpose

Let an editor or visitor know what can be seen now. Direction A was approved by Cheese.

## UX reasoning

One page total; each frame names its own state. Rejected repeated 0/44 because it implies per-frame progress.

## UI reasoning

In-frame labels at constant screen size; stale badge at lower edge to preserve the picture’s header. Amber has meaning only for old content.

## Ergonomics

44px recovery targets in state sheet; no hidden click required for status. Canvas previews remain passive.

## States

No preview, drawing, queued, waiting for editor, stale, ready, signed out, build missing, failed and offline; see state sheets.

## Motion

Replace only after first paint; optional 120ms opacity transition, instant with reduced motion.

## Accessibility

Text contrast verified from tokens. Single polite page announcement; no 44 repeated live regions. Status carries words, not color alone.

## Approved implementation notes

- Put one page total in a polite banner. Distinguish the editor’s Queued and Drawing from the visitor’s Waiting.
- Use screen-space status text inside the tile. Below 48 CSS px of rendered tile width, hide the status words and keep the page totals.
- Keep the older picture visible and label it Stale in the bottom-left while it is shown. A current picture has no Ready badge.
- Preserve existing sign-in, missing-build and load-error recovery. The state-sheet “Retry preview” control is proposed.
- The approved static study uses light tokens. Its dark palette and live first-visit camera were outside the verified UX pass.
