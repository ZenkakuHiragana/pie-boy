# 7. Size each split within its parent

- Status: accepted
- Date: 2026-12-30

## Context

When the input grows, an equal split should still look equal. Half of
a nested region is not half of the terminal. Dragging one boundary
should not require knowing which neighbours have explicit sizes.

## Decision

Interpret percentages against the parent space left after dividers.
Divide the remainder equally among unspecified parts. Allow all shares
to be written when they total 100%, allowing for rounding at the written
precision (e.g. three times 33.333333%). Report impossible distributions
rather than ignoring the last share.

Moving a divider resizes only its immediate neighbours in that split.
Reflow their descendants within their new space. Keep the new proportions
so the same space restores the moved boundary.

## Consequences

Changing the input height can move a horizontal boundary. Cells need
rounding, and a drag may turn implicit sizes into explicit ones. There
is no fixed cell count or configurable minimum or maximum.
