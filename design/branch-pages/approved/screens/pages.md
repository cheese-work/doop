# Pages

Doop frame `c0Iekt2FRS`

### Purpose

Open one SA004 branch by opening its page.

### UX reasoning

The existing Pages list carries the branch name and selection. A second switcher would repeat the navigation.

### UI reasoning

Use the Doop page icon, the original Add page glyph and the selected row’s paper-deep background. Show a state only where it helps.

### Ergonomics

The desktop list sits beside the canvas. At 390 px the panel uses at most 48% of the workspace. Scroll the list within the panel to keep the stage reachable. Rows use at least 44 px.

### States

Normal, hovered, focused, selected, historical and custom. Page rows stay available to viewers. Existing page names and links carry forward. Add page offers Branch page, Custom flow and Blank page.

### Motion

Immediate page change. No transition under reduced motion.

### Accessibility

Announce the current page with aria-current. Keep focus on the activated row until the user moves into the canvas.
