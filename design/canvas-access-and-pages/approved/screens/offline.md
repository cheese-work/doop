# Add page · disconnected

## Purpose

Keep the current Pages list readable while the room reconnects.

## UX reasoning

Keep Add page in its usual position and disable it while writing is unavailable. The existing notice explains the pause.

## UI reasoning

Keep Doop’s Pages toolbar, Plus icon and offline callout. The reconnect button exists in the review prototype.

## Ergonomics

The mock plus target is 44 px. On phone, the notice sits next to Pages in the open Layers sheet.

## States

Shows cached sample pages. Disconnection or a busy save disables creation. Control states are on Components.

## Motion

The room event updates the control and notice immediately. Reduced motion uses the same behavior.

## Accessibility

Native disabled prevents click and keyboard activation. The offline status uses text and the icon is decorative.

Applies to both 1440 and 390 px.
