# 9. Require opt-in for changes to agent behaviour

- Status: accepted
- Date: 2026-12-30

## Context

Installing a UI extension is not consent to change how the agent works.
A feature can do more than add a tab.

## Decision

Use boolean switches under `features`. Enable RADIO by default because
it is part of the fun of the interface. Leave QUEST off by default:
it adds instructions for the agent. Require explicit consent for such
changes, independent of where panels are placed.

## Consequences

Users must enable QUEST to use it. A layout is not a substitute for
enabling a feature. No object form is needed for a switch alone.
