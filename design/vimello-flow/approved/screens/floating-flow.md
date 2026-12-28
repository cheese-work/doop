# Floating flow

## Purpose

Find the next app screen, inspect a variant and leave a review note.

## UX reasoning

Show one stack per screen. Selecting a stack brings its destinations close and selecting it again expands the variants and zooms in. Select a variant to fit it in view. Scroll through the variants, choose a branch or open the prototype from fit view. Overview returns directly from any level.

## UI reasoning

An outline marks the current screen. Numbered tap areas on the capture match the available branches. The product view is an overlay on the existing canvas and keeps frame positions and Layers intact.

## Ergonomics

Controls use 44 px targets on phones. Pulled stacks and labels have dedicated room on narrow screens. Playback branches sit beside the capture on desktop.

## States

The prototype keeps notes and drafts for the preview session. In the product, saved notes use Doop comments. Leaving a variant preserves an unsent draft so the user can resume or explicitly discard it.

## Motion

| Trigger          | Prototype timing                                            | Reduced motion |
| ---------------- | ----------------------------------------------------------- | -------------- |
| Overview ready   | Stack drift, 5 s ease-in-out                                | Still stack    |
| Select screen    | Bring destinations closer, 550 ms desktop and 280 ms mobile | Immediate      |
| Open stack       | Spread and zoom, 490–595 ms ease-out                        | Immediate      |
| Fit variant      | Scale and centre, 390 ms ease-out                           | Immediate      |
| Previous or next | Browser smooth scroll                                       | Immediate snap |

## Accessibility

Tab and Enter operate stacks. Arrow or Page keys move through variants. Escape and Back return one level. Keyboard pin placement starts at the centre.
