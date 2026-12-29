# 6. Describe the screen in the configuration

- Status: accepted
- Date: 2026-12-30

## Context

A user arranging a page knows its two tab labels and where each panel
should go. Repeating the labels in an array makes a page harder to find.
A vertical split can mean a vertical rule or a vertical stack.

## Decision

Use `tabs.<outer>.<inner>.layout`. Replace the layout of a named built-in
page in place; append new pages to that tab in written order, even for
numeric labels. Name the placement directions `leftToRight` and
`topToBottom`. Each part is a panel or another split. Keep the wide and
narrow alternatives. Let users arrange whole panels, not their internals.

Keep named sessions under `terminals`; `terminal:name` refers to the same
session wherever placed. Unlike a leading @, it needs no YAML quotes.
Keep `keybindings` a flat action-to-keys table like Pi's, without repeating
the extension name on each action.

## Consequences

The path to a layout follows the path on screen. Reading order matters
for new pages, so enumerating JavaScript object keys alone is insufficient.
Prefer a single public format over compatibility with pre-release files:
users of those files must update them themselves.
