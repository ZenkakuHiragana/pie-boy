# 4. Keep the last input's changes readable after the reply

- Status: accepted
- Date: 2026-12-28

## Context

A memory lookup tool belongs in the inventory. A passage an extension
recalls for a particular call may appear only while Pi prepares that input.
The passage need not appear in the conversation or the saved session.

The useful time to read it is often **after** the agent has finished. A
live display would require catching the right instant. A token count would
say how much space the passage took, but not what the agent was told.

## Decision

**Keep the evidence for the latest input's [changes](0003-input-effects.md)
in memory, never on disk.** Include the text needed to read those changes,
even when the conversation view does not show it. Exclude image data,
internal metadata and signatures from the retained message diff.

Replace the observation at the next input, even if a tool call triggers
another model call before the user sends a new message. Discard it on
compaction, session switch or shutdown. These limits apply to pie-boy's
observation, not to Pi's own session records.

## Consequences

Keeping only the last input's changes does not bound their size. A large
insertion can take substantial memory, and text absent from the transcript
can be visible in EFFECTS.

We accept that cost because the wording itself is what the user came to
inspect. Reducing the work to display a change must preserve the user's
ability to read it. Skipping a long unchanged passage does that; replacing
changed text with a count does not.

EFFECTS is not an archive. After reopening a session, the user can inspect
its records but cannot recover a passage that existed only in memory.
