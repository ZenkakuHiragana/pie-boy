# 12. Request allowances only for official provider endpoints

- Status: accepted
- Date: 2026-12-30

## Context

Pi lets a gateway reuse a built-in provider ID and supply its own key.
A model can also override the provider's endpoint. The quota client
contacts the vendor independently of Pi's inference destination and
can read Pi's credentials itself. Omitting the key from its environment
would not prevent an unintended request.

## Decision

Before resolving credentials or starting a quota query, check the
configured provider and the selected model against Pi's built-in
endpoints for that provider. Treat custom or unverifiable destinations
as unsupported. Do not reuse an official reading for a gateway.

## Consequences

A gateway does not get an allowance reading even when its user has a
valid vendor account. Inference remains unaffected. Using Pi's built-in
catalog avoids maintaining a second list of vendor URLs.
