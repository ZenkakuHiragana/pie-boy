# 2. Keep the loadout, session context and last input distinct

- Status: accepted
- Date: 2026-12-28

## Context

Pi prepares an input that includes the `read` tool. After the reply, the
user disables `read`. Should we still count the tokens in its declaration?
Yes for that input, no for the current loadout. Disabling the tool by
itself changes nothing in the session record.

The user should be able to check a new configuration without sending a
throwaway message. They should also be able to inspect the input after the
reply. Showing the most recent input in the inventory would defeat the first
purpose. Rebuilding that input from current settings would defeat the second.
A label saying where the data came from would fix neither.

Part of the fun of pie-boy is exploring the agent's capabilities through
a Pip-Boy. The distinction between equipment and effects also tells us
where to look: in INV for a memory lookup tool, in STAT for a passage an
extension added just for this call.

## Decision

**Give each view a stable meaning. What it measures follows from the user's
question, not from which data happens to be available.**

- **What is equipped now?** INV shows the current prompt, tools and skills.
  In STAT > DETAIL, LOADOUT measures the current system prompt and active
  tool declarations.
- **What has accumulated on this branch?** CONTEXT measures what Pi builds
  from the branch's records. A reply can become part of CONTEXT as soon as
  Pi records it.
- **What did Pi prepare for the last model call?** LAST INPUT measures
  the input as observed by pie-boy. The reply to that call cannot be part
  of that input. It may be part of the next one.

The purpose determines the precision we need. For judging size, estimates
are useful. What cannot be approximate is *which input* we are measuring.
In DETAIL, the total and the breakdown must cover the same material under
the same counting rules. STATUS answers a separate question: how much of
the context window is in use now?

## Consequences

All three readings can have different totals at the same instant. Showing
only one would hide useful information. Even on resuming a session with
no observed input, both the current loadout and the recorded context can
be worth inspecting.

Let the user switch between readings. Use availability to choose the
**initial view** in DETAIL: prefer LAST INPUT, then CONTEXT if the branch
has content, otherwise LOADOUT. While the user is reading, keep their
choice unless it becomes unavailable. A new observation can update LAST
INPUT without taking the user away from LOADOUT.
