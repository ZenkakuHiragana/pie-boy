# 3. Measure effects against the session record for the same call

- Status: accepted
- Date: 2026-12-28

## Context

Suppose an extension adds the same task instructions to every model input
without recording them in the session. Comparing successive calls would
miss the instructions on the second call, even though they still take up
space and can still influence the reply.

Comparing the input with the session *after* the reply would introduce the
opposite error: the reply itself would look like something removed from
the input.

## Decision

**An effect is a difference within one call.** When Pi prepares an input,
compare the context Pi builds from the branch's records at that moment
with the input pie-boy observes. That observed input is
[LAST INPUT](0002-context-views.md). Only its breakdown carries the changes
shown in STAT > EFFECTS. Later replies and configuration changes belong to
neither side of the comparison.

**Determine what changed from the content, not from the token count.**
Measure both sides with the same counting rules and subtract before rounding.
For example, changing `Reply in English.` to `Reply in French.` can change
the entire answer without changing the estimated size. A change with no
net gain or loss (`±0`) is different from no change. Neither can be inferred
when we did not observe the input.

## Consequences

The overview shows where to look and how much the size changed. The
detail shows what changed. **Group the evidence by what the user needs to
compare**, even when the underlying data is organized differently.

- If `expires_in_days` becomes required and its maximum falls from 30 to 7,
  show both changes under that argument. Use the same columns in INV and
  EFFECTS. Let descriptions wrap in their own column so the name and its
  requirements stay together. Use JSON when the table cannot express the
  schema faithfully.
- For messages, preserve order and show changes at the same position
  together, even across categories. Keep a removal at the start and an
  addition at the end visibly separate. Equal token counts do not establish
  that one message replaced the other.

The comparison establishes a difference, not its author. For example, a
missing tool declaration alone does not tell us that Pi hid it. Mark it
as hidden only when Pi supplies that information.

An instruction already present on both sides will not appear as an effect.
The observation is neither a prediction of the next call nor proof of the
final payload a provider received.
