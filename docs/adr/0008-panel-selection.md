# 8. Remember panel selection separately from keyboard focus

- Status: accepted
- Date: 2026-12-30

## Context

While writing a reply, scrolling the conversation is predictable.
On QUEST the same shortcut could instead move an unseen part of the
detail or change the selected task. A remembered panel is not an
instruction to send it editor input.

## Decision

On entering a page, start in the editor if the conversation is visible,
otherwise in panel mode. In the editor, leave Pi's conversation scrolling
to Pi when visible; do not scroll a hidden transcript or another panel.
Respect Pi's own dialogs and completion. In panel mode operate the selected
panel. A wheel targets the area under the pointer.

Prefer the user's previous panel on that page if visible. Temporary
absence alone must not erase it. Otherwise prefer an entry point such
as a master list or terminal, breaking ties in layout order; fall back
to the first panel. Selecting a task is distinct from selecting its list.

## Consequences

No page-level `focus` or `primary` override is needed. To scroll another
panel with keys, first switch to it. A list on the right can be selected
before the detail on the left. Selection memory need not survive restart.
