# Add page · reconnected

## Purpose

Enable Add page when a writable room reconnects.

## UX reasoning

Keep the action and current list in place so the user can resume immediately.

## UI reasoning

Restore the usual plus treatment and clear the offline notice.

## Ergonomics

Same 44 px prototype target and reach zone as offline. Layers stays open on phone.

## States

Connected enables the action. Saving disables it temporarily. The current permission and write-error paths apply.

## Motion

Enable the control immediately, including under reduced motion.

## Accessibility

Retain the Add page label and blue focus ring. The room event does not grab product focus.

Applies to both 1440 and 390 px.
