# Instructions for agents working on pie-boy

## Language and commits

Use English for documentation (including the README, ADRs and this file),
code comments, tests, commit messages, and issues and pull requests you
write. Speak Japanese with the user.

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)
for new commits. Do not rewrite existing history to match.

- Write a short subject in the imperative: `type: what changes`. Use a
  scope when it helps identify the area, as in `fix(layout): resize only
  the panels next to the divider`. Do not add emoji.
- Choose the type by the purpose of the change: `feat` for a feature,
  `fix` for a bug fix, `refactor` for restructuring without changing
  behavior, `perf` for performance, `test` for tests, `docs` for
  documentation, `ci` for automation, `build` for builds or dependencies,
  and `chore` for other maintenance.
- After a blank line, explain why the change was needed. Refer to relevant
  ADRs rather than repeating them. Omit the body if the reason is obvious,
  as in `docs: show Pi compatibility status in the README`.
- For breaking changes, put `!` before the colon and include a
  `BREAKING CHANGE:` footer explaining what is no longer compatible.

## What belongs in the README

The README helps newcomers decide whether to use pie-boy and get started.
Include only what it can do and the steps and settings needed to start.

Before adding a sentence, ask whether it changes what the reader will do.
If not, leave it out.

- Describe each capability in one short sentence. Do not walk through
  every gesture and its visible effects. Readers can see those for themselves.
  - For example, `You can drag the rule with the mouse to resize the panels.`
    is enough. Omit the kinds of drag handles, the fact that sizes are
    saved, and where they are saved.
- Leave out how things work, storage locations, internal files, and
  implementation constraints.
- Do not explain mistakes or failures. Warnings and the UI should speak
  for themselves. If you feel the need to explain one in the README,
  fix the product so the explanation is unnecessary.
- Leave lists available through editor completion, such as action names,
  to `config.schema.json`.
- Being true is not a reason to include a sentence. The reader needing
  it is.

## Writing the changelog

Pi shows entries from `CHANGELOG.md` under **Extension Updates**. Write for
someone who already uses pie-boy: what will they notice after updating,
and what, if anything, do they need to do?

- Update the changelog only when preparing a release. Compare the release
  candidate with the last published version and summarize the net changes.
  Do not maintain an `Unreleased` section.
- Use a heading like `## [0.1.1]` for each release, newest first. Match
  the version in `package.json` so Pi can identify the release.
- Write one short bullet per user-visible change, not per commit. Name
  the affected screen, command or setting and describe the effect.
  For example, write "Switching back to CHAT is faster in long sessions."
  rather than "Reuse cached transcript rendering across page switches."
- If users need to act, say who is affected and exactly what to do.
  For a renamed setting, give both the old and new names.
- Omit changes that only affect development, such as internal refactors,
  new tests and CI maintenance.

## Writing readable tests

Readers should be able to explain what a test protects, the scenario it
covers, and what outcome counts as correct without first deciphering the
implementation or the input generator. On failure, the output should show
which scenario failed and how the actual result differed from the expected one.

- Name the behavior the test protects, not just the technique or function.
- Derive expectations from the feature's purpose or the agreed specification.
  Do not repeat the implementation's calculation to get the expected value.
  Before turning a counterexample found during exploration into a regression
  test, check that the disproved hypothesis actually follows from the spec.
- Keep the inputs and actions that define the scenario close to the
  assertions. Even when extracting shared setup, leave the conditions
  that affect the outcome visible at the call site.
- Observe the behavior where it matters. For Pi compatibility, have Pi
  itself run the part whose behavior must not change. Do not recreate it
  in the test.
- In generated tests, use a small example to show what varies and what
  must hold across those variations. On failure, report the concrete
  inputs or action sequence and the values that differed, not just the seed.

For example, when `old A A` becomes `A A new` in
[EFFECTS](tests/effects-properties.mjs), **two** identical messages remain
between the deletion and the addition. We count messages, not distinct texts.
For [chat images](tests/pi-chat.mjs), the absence of an image alone is not
a pass. Check that Pi draws the image first, then that showing the tabs
hides the image but leaves the tool call visible.

## Design decisions

Stop and ask the user rather than deciding on your own when:

- You would change, make an exception to, or abandon an approved decision
  (an ADR or an agreed principle or policy). This includes rewriting
  documentation to match the implementation.
- Your way of making a requested fix would introduce new user-visible
  behavior or a new trade-off, such as network access, memory use, or a limit.
- Two or more options remain and the goal does not determine which to choose.

Even a broad request such as “fix everything” does not delegate design decisions.

### Trial: improvements beyond the request

Do not implement improvements that are unnecessary to meet the request
and existing agreements. Do not ask the user just to decide whether to
include such improvements, either.

This does not excuse skipping necessary verification or the consultations
required above. It does not imply approval of the status quo.

## Architecture decision records (ADRs)

### Before and after implementation

- Before implementing a change, read the relevant ADRs in `docs/adr/`.
  Identify the decisions to uphold and the purpose of the feature that
  motivated them.
- If the implementation conflicts with an approved decision, stop there.
  Show the user where and why they conflict and ask how to proceed.
  Do not change the ADR to fit the implementation.
- After implementation, verify that the changed feature both follows
  the decisions and still serves its original purpose.

### Writing an ADR

Keep one ADR per design decision in `docs/adr/`. Write it so future
readers can follow why the decision was made.

- Title: the number and what was decided.
- `Status` and `Date`: approval status and date.
- `Context`: the feature's purpose, the values that mattered, and the
  circumstances that called for a decision.
- `Decision`: what was chosen and why.
- `Consequences`: what we gain and the constraints and costs we accept.

Omit lists of implementation files, progress reports, and descriptions
of the current implementation state.

### Approval and changes

- Mark a decision `accepted` only if the user approved it, even when
  writing the ADR after implementation. Existing code, passing tests,
  and an agent's interpretation are not evidence of approval.
- Get the user's approval before implementing a change, reversal, or
  exception to an approved decision. Record what changes and how in a new ADR.
- Do not rewrite accepted ADRs. Only when the user approves a replacement
  ADR, change the old ADR's `Status` to `superseded` and link to its successor
  there.
