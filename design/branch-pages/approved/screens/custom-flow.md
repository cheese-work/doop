# Custom flow

Doop frame `RMMy9JVg18`

### Purpose

Create a custom flow from Add page, enter a page name, and choose a source app and branch together. The new canvas starts empty. The prototype shows Connection review as the sample result.

### UX reasoning

Custom pages bind to one source branch. The list shows provenance alongside the flow name and the canvas repeats it in readable text.

### UI reasoning

Keep only Home, HomeConnecting and ConnectedResult in sequence. Arrows indicate the path.

### Ergonomics

Keep the flow in reading order on narrow layouts. App frames are sample previews and carry no actions in this design.

### States

Available source, source awaiting build and historical source use the same lifecycle messaging as branch pages. When the branch disappears the recorded source stays visible.

### Motion

Page opens immediately. Screen samples are static.

### Accessibility

Branch provenance is text. Reading order follows the flow. Arrows are decorative.
