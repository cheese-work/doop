# Floating screen flow · approved r7

[RC-667](https://multica.congvc.dev/cheese-work/issues/01a2adf7-0778-7198-977a-fa956b174257) records Cheese's Gate 2 approval and links to the restricted Doop design at snapshot `z6JJi09YTs`. The two locked screens are the floating flow prototype and its interaction notes. The r7 UX review covered the revised tap areas using Chromium and left signed-in player click-through for live verification.

[LOCK.json](LOCK.json) records the checksums for the stored snapshot and the HTML exports. Doop composes the prototype's component instances during export, so the composed HTML has a separate checksum. Use the issue to locate the design and replay the comparison in Doop. The original HTML and app images stay in Doop, as approved in the publication decision on RC-667.

The [screen documentation](screens/floating-flow.md) describes the approved interaction. RC-667 defines the native implementation, including persistent comments, phone tap targets of at least 44 px, a full-card Failed target and branch options limited to available actions.
