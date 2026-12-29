# 10. Choose how to draw the art, not which file to use

- Status: accepted
- Date: 2026-12-30

## Context

The vitals panel can appear outside STAT. An image choice and a separate
Kitty switch made it unclear whether pixel art meant a built-in logo
or drawing a custom image with text.

## Decision

Use `vitals.art` for every placement. In `auto`, prefer custom art and
use Kitty when supported. In `pixel-art`, draw custom art with text.
Both use the Pi logo when no image is supplied. In `off`, skip the art
but keep the activity label: it still works between the gauges.

## Consequences

One setting replaces two. There is no override to force the built-in
logo while custom artwork is installed.
