# 5. Change only the item the user selected

- Status: accepted
- Date: 2026-12-28

## Context

A user can select an item in pie-boy while another editor or agent
changes the same file. By the time the user confirms, the selection
may be out of date.

Suppose QUEST shows two identical tasks. The user selects the first,
and another editor removes one. The file now looks the same whichever
task was removed. Deleting the only remaining match could delete the
other task.

In RADIO, two stations can have different names but share a source.
If the selected station disappears, the other station is not necessarily
the selected station under a new name.

## Decision

**Change only the item the user selected.** If pie-boy cannot tell at
the time of the change which item the user selected, it must not apply
the change to a substitute.

A single match in the current file is not sufficient evidence on its
own. The user's confirmation applies to the item they chose, not to
whichever item now matches.

## Consequences

An unrelated item stays intact even if the user retries an operation
that took effect but reported a failure. The same rule can prevent
a legitimate change when a rename and a removal are indistinguishable.
The user may have to select the item again.
