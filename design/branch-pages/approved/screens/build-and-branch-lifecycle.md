# Build and branch lifecycle

Doop frame `mlk3tspgEg`

### Purpose

Open a branch before its first build, or revisit a merged or deleted branch.

### UX reasoning

A page can exist independently of build availability. Removing a ref leaves a stable page and allows review of saved work.

### UI reasoning

Use concise row statuses. In the stage, distinguish no build from a historical preview and explain why.

### Ergonomics

Keep long branch names wrapped. The Pages list remains the path back to main at both widths.

### States

No build waits for publication. Merged and deleted pages show the last stored preview when available and preserve frame anchors even if no preview is available.

### Motion

No animation on status change.

### Accessibility

State appears in words with a visible heading. In production announce build availability without stealing focus.
