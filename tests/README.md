# Regression tests

From the repository root:

```sh
export PI_SCRATCHPAD="${PI_SCRATCHPAD:-$(mktemp -d)}"
mkdir -p "$PI_SCRATCHPAD"
node tests/run.mjs
```

The tests use the host Pi packages through its TypeScript loader dependency
(jiti), without loading pie-boy's optional native/audio dependencies. By default
these are read from Pi's managed install at `~/.pi/agent/install/`. For another
installation, set `PI_TEST_MODULES` to its `node_modules` directory (containing
`jiti` and `@earendil-works/pi-*`). Tests also need the pinned `gpt-tokenizer`
dependency: a local extension `node_modules` is preferred, then the deployed
`~/.pi/agent/extensions/pie-boy/node_modules`. For an isolated dependency install,
set `PIE_BOY_TEST_MODULES` to its `node_modules` directory. The loader checks the
version against this extension's manifest. No network or model request is made.

Context tests cover current-branch replay, request edits and forced prompts,
model-specific thinking, tool estimates, hidden declarations, navigation,
compaction, failed captures, fallback updates and version-key invalidation.
Panel tests render the registered panels using Pi's layout engine, including
split layouts, narrow widths and visible scrollbars. They do not exercise a
live terminal, provider tokenization or an actual extension loadout.

Capture observes pie-boy's `context_with_system` handler, as pi-context-view's
Usage capture does. Later context handlers and provider payload serialization
can still differ; this is not a final-provider-payload inspector.
Prompt/tool origin metadata describes declaration evidence, not every conversation
edit. CONTEXT no longer displays a SYSTEM/SYS origin row; normal observed inventory
titles also omit it. Recorded and live-fallback INV titles retain existing notes.
The separate Pi estimate is also an estimate: a non-null API value is not
necessarily provider-reported usage.

Observed run options distinguish explicit force (including empty/equal text)
from known no-force, and are retained through retry until `agent_settled`.
Pi can recompute hidden declarations in private per-turn option copies; those
unexposed changes, like later context handlers, remain outside this hook's
observation. No provider-specific payload parsing or private session access is used.


## Configuration and QUEST checks

`config.mjs` covers defaults, validation, key overrides and hints;
`status-art.mjs` checks art modes, rendering and animation scheduling.
`quests.mjs` exercises the TODO template, parsing, completion, stale and duplicate
rejection, watching, confirmation and model instructions. `config-startup.mjs`
checks configuration-dependent startup and optional imports; `input.mjs` covers
input routing and bindings. These use a fake Pi harness where applicable, not a
live terminal or provider; they do not verify live terminal or provider behavior.

## Terminal panel checks

`terminal.mjs` covers the `terminals` and `pages` settings, key encoding, mouse
reports, color mapping, command lookup, and what happens to a program: it starts
on first draw, exits, restarts, fails, is paused (flow control), holds its screen
(synchronized output) and is killed at shutdown. Along the way it checks the
private fields of `@xterm/headless` that a terminal session (`state/terminal.ts`)
reads: the Kitty keyboard flags and the mouse service. It also drives the terminal
panels through Pie-Boy's real shell (`createShell`) and input routing, the mouse
included (SGR input to Pi's fullscreen renderer). A
fake pty stands in for node-pty, so no program runs; the emulator is the real
`@xterm/headless`, read from this repository's `node_modules`. The startup
scenarios in `config-startup.mjs` check that terminal modules load only when
`terminals` is set, and that a page naming an unknown terminal stops Pie-Boy from
loading. `config-schema.mjs` checks that `config.schema.json` (for editors) names
the same settings, keybinding actions and panels as Pie-Boy, and agrees with it on
terminal names, keys and sizes. `terminal.mjs` needs `@xterm/headless` in this
repository's `node_modules`; `PIE_BOY_TEST_MODULES` does not apply to it.

`layout-sizes.mjs` covers moved boundaries: the share a drag gives (as few decimals
as give the same cells), which part a drag moves (parts without a size included) and
where in a layout it is, and where the new size is kept. For a layout of the config's
`pages`, the config file gets it: one value in place in JSON, JSONC (comments, CRLF
and a byte order mark kept) and YAML, the first entry for an inner tab written, the
last size saved winning, and a file whose keys are written twice, or that would not
read back as written (a YAML merge key), left as it was. For a built-in layout,
`sizes.json` gets it, the config file is left alone, and the next start shows it
while pie-boy has that built-in layout. It writes real files in a scratch folder. `terminal.mjs` reads mistakes in `pages`
(shown where they are, also through the real shell), drags a rule in the real shell,
and checks that a size that is not saved is told.

## Checks on the real node-pty and Pi

`tests/live/` holds checks that need the native node-pty, real programs and a
real Pi, which `run.mjs` does without. Run them on Windows and on Linux (WSL works)
after changing the terminal panels, node-pty or its version:

```sh
PI_SCRATCHPAD=<dir> node tests/live/terminal-live.mjs
PI_SCRATCHPAD=<dir> PI_CLI=<Pi's dist/cli.js> node tests/live/pi-e2e.mjs
```

`terminal-live.mjs` checks that what pie-boy adds to node-pty on Windows still
finds node-pty's fields, and that programs start, exit, restart, get killed (right
after starting, and while a command runs) and take keys (Ctrl+C, keys right after an
exit, keys while node-pty is paused) without leaving processes, pseudo consoles or
handles behind. It also checks that mouse reports reach a program, in the SGR
encoding and in the legacy encoding. Past column 95, a legacy report is bytes that
are not UTF-8 text: elsewhere than on Windows, pie-boy has node-pty write them as
they are, and the test checks that they reach the program unchanged; on Windows,
where ConPTY passes only UTF-8 text, it checks that they are not sent. And it
checks that keys, a paste and focus reports reach a program as the same bytes on
Windows, where they go through ConPTY's console host in win32-input-mode, as on
Linux (docs/adr/0001-terminal-panel-io.md). Like `run.mjs`, it reads Pi's packages from Pi's managed install,
or from `PI_TEST_MODULES` where Pi is not installed that way (on Linux or WSL,
for example, this checkout's `node_modules` works). `pi-e2e.mjs` runs Pi in a pseudo-terminal with this checkout loaded
and drives a pager (`less`) and a shell (`bash`; Git's on Windows) in terminal
panels: keys, exit and restart, a missing command, `focus`, Ctrl+C, `/new`, a
click that gives a terminal the keys, and the wheel in `less --mouse`.
`PI_CLI` defaults to the Pi in this checkout's devDependencies.

## Behavioral and representation checks

`behavior.mjs` fixes exact category values from an independent text-only
chars/4 oracle across 75 edit fixtures and checks real Pi history edits,
branch navigation, repeated messages with distinct IDs, and model changes.
`skills.mjs` uses a real temporary UTF-8 file and independently known nonzero
LIST/LOAD values, including cached updates and final right-column positions.
`contribution-contract.mjs` covers per-message ceilings, stable zero-label
insertion order and multiple projected messages from one source.
`retention.mjs` checks that retained conversation edits contain only numeric
parts and model identity, never original messages or metadata.

For an additional old/new observable comparison, supply an archived baseline
extension directory (including its tests/support.mjs):

```sh
node tests/compare.mjs BASELINE_EXTENSION_DIRECTORY
```

A baseline from before the rename to pie-boy reads `PI_CRT_TEST_MODULES` instead of
`PIE_BOY_TEST_MODULES`; set both when its tokenizer dependency is not installed.

This checks 191 checkpoints including prompt, declarations, origin, ordered
parts, INV rows and picks (new counter-provenance metadata is excluded). Equality with a baseline supplements the independent
specification expectations; it is not itself proof that either side is correct.


## Local text-counting methods

Recent GPT-like model IDs (`gpt-`, `chatgpt-`, `o` followed by digits, including
vendor-prefixed IDs) use `o200k_base`. Claude model IDs with a readable version
(`claude-opus-5-5`, `anthropic/claude-sonnet-4.6`, `claude-3-5-haiku`, after any
`/`, `.` or `:` prefix; an 8-digit date is not a version) use the ctok family that
version routes to, as ctok's own routing does: 3.0 to 4.6 `ctok_v3`, 4.7
`ctok_v4.7`, 4.8 and later `ctok_v4.8`. Other or unknown models, including
Claude IDs without a version of 3 or later, use the original per-message
`ceil(UTF-16 length / 4)` rule. This deliberately coarse policy is
not a legacy-GPT compatibility table. Virtual routing uses the latest successful
recorded physical model before choosing a method.

CONTEXT and the PROMPT/TOOLS/SKILLS lists show a right-aligned `TOKENIZER: <method>`
(or just the method in narrow panels). The top context number still uses Pi's own
estimate when available, otherwise a marked `≈` local-sum fallback. The local
method applies to the breakdown and inventory, not the separate Pi number. Images
still use Pi's heuristic, and same-model reported reasoning can set a lower bound.
Tool definitions still use the shared display-counting representation rather
than a claim to reproduce provider-native tool serialization.

The ctok counters (`state/ctok.ts`, a port of ctok 1.4.0) count text as ctok
reconstructs Claude's `count_tokens`: the tokens it costs as one user message,
without the measured message frame, and 0 for empty text. Like ctok they predict
counts, not Anthropic's token boundaries, and they inherit ctok's documented gaps
(for example Opus 5's free trailing ASCII whitespace). The vocabularies are ctok's
release files, unchanged, in `vendor/ctok/`; a family's file is read and indexed
the first time that family counts, and `countText` counts every family. Unicode
properties come from the running JavaScript engine except canonical combining
classes, embedded from Python's `unicodedata` 16.0.0; characters assigned after
ctok's measurements can count differently.

`ctok.mjs` checks the vendored files against ctok's release hashes, the version
routing, and ctok's recorded `count_tokens` fixtures for the held-out MultiPL-E
and Rosetta Code samples, which v3 and v4.7 must reproduce exactly. Against ctok's
own (Python) counts it checks v4.8 on those samples, frame-sensitive strings,
ctok's own test strings, and long inputs: the joined MultiPL-E documents and long
runs of newlines and of combining marks, which must not take quadratic time. To
update ctok, replace the vocabulary files and these fixtures from one release and
port its rule changes; a family added to `CTOK_FAMILIES` gets its counter.

`tokenizers.mjs` uses constructed fixtures with fixed ordinary-text BPE counts
from official Python `tiktoken` 0.14.0 and ctok counts from Python ctok 1.4.0. It checks GPT/Claude/fallback capture and model
switches in every order, virtual routing, literal special-token-like input,
shared inventory counts, and raw skill LOAD after source deletion. Numeric
conversation contributions contain all startup methods; no request-only text is
retained for later retokenization. Skill LOAD selects the counts made from the
original UTF-8 decoded prefix (up to 256 KiB), not the sanitized display preview.

To add a local method, add a counter to `state/tokenizers.ts` and update its
model-selection rule, then reload. The counter set is immutable during a module
generation; adding methods to already-captured records at runtime is unsupported.
Each registered method adds capture work and numeric slots. Validate new tokenizer
boundaries and prompt-part attribution rather than assuming BPE additivity.


The live canonical history remains owned by Pi and is measured with only the
selected method. Request-only edits still receive every startup method before
their raw payload is discarded. pie-boy owns its BPE encoder and disables its
raw-word merge cache without changing another extension's shared encoder.
Each counter but chars/4 has a bounded 8192-entry memo, above the distinct texts of a
long branch, that stores SHA-256 keys of exact UTF-16 input and numeric
counts only. Changed input recomputes; cache eviction can also cause recomputation.
This avoids repeatedly tokenizing unchanged history without retaining its words.
`tokenizer-runtime.mjs` checks encoder isolation, the absence of input-word cache
entries, bounded memo hits/eviction, and no native BPE on ordinary non-GPT history
in an isolated subprocess. These are retained-state checks, not secure heap erasure.


## Context display and skill previews

The top capacity bar and numeric reading share a row. BREAKDOWN bars use a separate
linear token axis: round the largest part upward to a 1/2/5 power-of-ten limit.
Its 0 and upper limit are shown above the bars. The right percent column continues
to use the model capacity stated in its `of <window>` header; it is not the bar's
percentage. At an axis threshold all bars can rescale. When bars do not fit, their
axis is omitted too; right-aligned numeric columns take priority.

Skill previews omit valid YAML frontmatter using Pi's existing parser. Invalid
YAML falls back to the original preview. LOAD still counts the original bounded
UTF-8 text, including frontmatter, not what remains visible. Existing file errors
and truncation warnings are unchanged. `context-layout.mjs` checks inline usage,
columns, eighth-cell scale differences and threshold changes; `skill-preview.mjs`
checks frontmatter, malformed input, raw LOAD and source-deletion model switches.

The tokenizer belongs to the BREAKDOWN heading, sharing its row when it fits.
In narrow context panels each part label precedes its numeric row rather than
becoming an unidentifiable ellipsis. INV method rows remain single-row.
Frontmatter removal requires standalone opening and closing marker lines; invalid
or incomplete framing keeps the original preview, as do YAML parse exceptions.

`quest-store.mjs` runs fault injection in an isolated subprocess and adds
initialization-failure, concurrent in-process editing,
symlink preservation, ambiguity and snapshot identity regression checks.
`panel-keys.mjs` checks remapped/disabled RADIO, model and TREE keys and displayed
hints. Set `PI_SCRATCHPAD` to an existing writable directory as above; new test
fixtures stay there. Prompt tests check injection behavior, not whether
an actual model records or deletes tasks as instructed.

`quest-ui.mjs` compares actual QUEST and INV layouts, margins, themed selection
markers and headers at wide and narrow widths.

`quest-context.mjs` checks delivery of opaque provider instructions, preservation
of the incoming system prompt, and lifecycle boundaries. It does not evaluate prose.
