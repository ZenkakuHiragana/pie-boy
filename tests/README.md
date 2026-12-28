# Tests

## Running the tests

From the repository root:

```sh
npm install
npm test
```

The tests use the Pi in this repository's devDependencies and make no network
or model requests. Set `PI_SCRATCHPAD` to an existing folder to keep the runner
from removing its scratch directory.

```sh
npm test -- --test-name-pattern=effects
npm run coverage
npm run typecheck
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
node-pty or its version:

```sh
PI_SCRATCHPAD=<dir> node tests/live/terminal-live.mjs
PI_SCRATCHPAD=<dir> node tests/live/pi-e2e.mjs
```
