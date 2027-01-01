# Legacy links

Doop frame `TVP-hKYMdn`

### Purpose

Open an old frame link and see its original pins with context.

### UX reasoning

Keep the existing page and frame IDs. Bind an unambiguous old page to the branch it currently displays. Preserve ambiguous old pages as historical until provenance can be verified. In this sample, Page 1 and SA004 PR #548 retain their names, while Staged remains Branch unknown.

### UI reasoning

Show a short explanation for the legacy entry path. A comment can carry the original branch when it was recorded.

### Ergonomics

The notice and comment follow the linked frame in the same workspace at both widths. Normal page opens keep the canvas clear of the notice.

### States

Existing page links still address the same page. Frame and comment links resolve to their original targets and positions. If a prior branch is unknown, show Earlier preview · branch unknown. If a frame preview is missing, preserve its target and show availability text.

### Motion

Jump directly to the target; reduced motion also jumps.

### Accessibility

Focus the linked frame before its thread. Announce missing provenance or unavailable preview in text.
