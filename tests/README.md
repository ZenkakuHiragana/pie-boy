# Tests

## Running the tests

From the repository root:

```sh
npm install
npm test
```

The tests run against the Pi in this repository's devDependencies, take about a
minute, and make no network or model requests. To keep the files they write, set
`PI_SCRATCHPAD` to an existing folder.

`npm run typecheck` checks the types.

## Adding a test

A test is a file in `tests/` whose default export is an async function, called from
`tests/run.mjs`. Add the call there. Start the file with a comment saying what
behavior it holds pie-boy to.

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
