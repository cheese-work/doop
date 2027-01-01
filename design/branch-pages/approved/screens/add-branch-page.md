# Add branch page

Doop frame `Z0H0aDuNaZ`

### Purpose

Create a page for an SA004 branch.

### UX reasoning

Use the existing Add page entry and replace the list in place. Keep the viewport and canvas context during selection.

### UI reasoning

Choose the app first, then search its branches. Show build availability and one confirmation. The selection stays visible after a failed save.

### Ergonomics

Keep the search, branch result and confirm in source order with 44 px controls. Escape or Cancel returns focus to Add page.

### States

Loading, filtered empty, disabled confirmation, no build, offline and save failure. Reuse an existing app/branch page on duplicate or retry.

### Motion

In-place swaps use 0 ms. Loading uses text.

### Accessibility

Announce status, label input, keep cancellation available. On successful creation focus the new selected row.
