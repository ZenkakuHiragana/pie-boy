# 11. Track goals the user intends to resume

- Status: accepted
- Date: 2026-12-30

## Context

QUEST helps the user remember what they were trying to do before a
detour. Treating every unanswered suggestion as a task buries that goal.
Work completed in another conversation can be proposed again if nobody
checks the list, and a session can end before the user's next reply.

## Decision

When QUEST is enabled, ask the agent to keep one task per user goal.
Record explicit requests and unfinished work the user intends to resume.
A change of subject alone does not establish that intent.

Check for related tasks when resuming or finishing work, regardless of
which conversation recorded them. Keep only the remaining work. Remove
completed tasks and subtasks when completion can be verified, or when
the user explicitly abandons them. If only the user can judge completion,
wait for confirmation rather than interpreting silence as acceptance.

## Consequences

A verified result need not wait for another message. Uncertain tasks
remain on the list. The agent must distinguish an independent goal from
a step towards another goal, and may need to read the list even when
the user did not mention QUEST.
