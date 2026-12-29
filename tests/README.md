# Tests

## Running the tests

Run these commands from the repository root. If you already installed the
development dependencies for the current lockfile, skip `npm ci`. The tests
load the local Pi; they need neither a global Pi nor a model sign-in.

```sh
npm ci
npm run typecheck
npm test
```

On a headless Linux host, run `COLORTERM=truecolor npm test` so Pi renders the
RGB colors checked by the terminal tests. To keep the runner's scratch
directory, set `PI_SCRATCHPAD` to an existing folder before running the tests.

To investigate a failure, use the prefix printed before the colon in the
test name. For example, rerun the EFFECTS tests or collect coverage:

```sh
npm test -- --test-name-pattern=effects
npm run coverage
```

The pattern is a regular expression on test names, not filenames. Use
`--test-name-pattern=^effects:` for the EFFECTS group alone. Coverage reports
the application TypeScript loaded during the run, not files never imported.

## Adding a test

Register the behavior in [run.test.mjs](run.test.mjs). The suites run in order
and share Pi and its TypeScript loader. Put a new suite in a module exporting
an async function as its default. Import it through `suite` so selecting a
different test doesn't run its setup.

```js
test('radio-search: An older search cannot overwrite a newer one', suite('./radio-search.mjs'));
```

Start the file with a comment saying what behavior it holds pie-boy to.
For example, in [EFFECTS](effects.mjs), changing `old A A` to `A A new`
leaves **two messages** between the edits, even though they say the same
thing. [The generated test](effects-properties.mjs) varies the messages
between the edits. If it fails, read the shortened example and the expected
and actual counts under `cause`. Rerun the same command to repeat the fixed
seed with the installed version of fast-check.

`tests/support.mjs` gives what most tests need:

- `load('panels/status.ts')` imports a pie-boy module through Pi's TypeScript loader.
- `renderLayoutFrame`, `theme` and `plain` draw a panel and read its text.
- `harness()` runs the CONTEXT and INV features on a fake Pi session.

Put files a test writes in a new folder under `PI_SCRATCHPAD`.

## Checks on the real node-pty and Pi

`tests/live/` holds checks that need the native node-pty, real programs and a real
Pi. Run them on Windows and on Linux (WSL works) after changing the terminal panels,
node-pty or its version. Both checks need Bash, and the Pi check also needs
`less`. On Linux, put them on `PATH`. On Windows the tests expect Git for
Windows at `C:\Program Files\Git` and use its `usr/bin/bash.exe` and
`usr/bin/less.exe`:

```sh
scratch=$(mktemp -d)
PI_SCRATCHPAD="$scratch" node tests/live/terminal-live.mjs
PI_SCRATCHPAD="$scratch" node tests/live/pi-e2e.mjs
```
