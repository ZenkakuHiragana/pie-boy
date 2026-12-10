# Pie-Boy

A Pip-Boy-style terminal UI for Pi Coding Agent.

## Installation

```bash
pi install git:github.com/ZenkakuHiragana/pie-boy
```

The tabs need Pi's full-screen mode and a terminal of at least 80 columns and
14 rows. In a smaller terminal Pi's own screen is shown, and the tabs come back when
the terminal is larger.

## Controls (defaults)

- Alt+O: Switch focus between the panels and chat input.
- Alt+J / Alt+K: Next / previous primary tab.
- Alt+H / Alt+L: Previous / next inner tab.
- Alt+1–6: Open a primary tab:
  - 1: TERM
  - 2: STAT
  - 3: INV
  - 4: DATA
  - 5: MAP
  - 6: RADIO
- Drag the rule between two panels, or the title line of the lower one, to resize
  them. The new size is saved in the config file (see [Pages](#pages)).

## Features

### TERM

- CHAT: The conversation, with thinking and tool-log panels.
- LOG: Tool execution history.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/81bc6ca1-5a59-431f-8bfd-460f7c06b828" />

### STAT

The agent's status: context usage, cache hit rate, 5-hour and weekly limits,
and response history.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/0a9a6b1a-e60e-4806-8f6a-0d5b466b0ff2" />

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/cda78e9f-47d9-4f9b-ab3a-84cc16f01d11" />

### INV

Inspect the agent's context and capabilities.

- PROMPT: System prompt and context breakdown.
- TOOLS: Tool definitions, including MCP and extension tools.
- SKILLS: Skill definitions.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/a3acc9e6-97b0-4f7a-bb72-e4c121aa5d77" />

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/08ab93ee-778f-4e23-bfed-b6ef25b0cdd1" />

### DATA

- QUEST: A local TODO list, disabled by default. See [QUEST](#quest).
- GIT: Diffs and commit history.
- MODELS: Browse and switch models, like `/model`.
- EXTENSIONS: Loaded extensions.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/6ad4e938-0b4c-42ef-9882-3705e385ab3e" />

### MAP

- TREE: Browse the conversation tree and preview messages, like `/tree`.
- SESSIONS: Browse and resume saved sessions, like `/resume`.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/5bb92f30-3efe-45ed-bd0f-10645cf00c63" />

### RADIO

Play music from YouTube, powered by [distubejs/ytdl-core](https://github.com/distubejs/ytdl-core).

- STATIONS: Saved stations from `pie-boy/radio.json` in Pi's agent directory.
- SEARCH: Find songs and playlists on YouTube Music to play or save.
- OUTPUT: Choose an audio output device.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/8595c4a2-672b-43db-800b-8358b895b5e8" />

## Customization

### Configuration

Create `pie-boy/config.json` in Pi's agent directory (`~/.pi/agent` by default),
then run `/reload`. `config.jsonc` (with comments and trailing commas),
`config.yaml` and `config.yml` are read as well; with more than one, the first in that order
is used. For example, this enables QUEST and renders STAT images as text:

```json
{
  "quest": { "enabled": true },
  "stat": { "kitty": false }
}
```

Omitted settings keep their defaults. To have your editor check the file and
complete its keys as you type, add the schema:

```json
{
  "$schema": "https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/config.schema.json"
}
```

In `config.yaml`, editors with the YAML language server read the schema from a
first-line comment:
`# yaml-language-server: $schema=https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/config.schema.json`.

| Setting | Default | Description |
| --- | --- | --- |
| `stat.art` | `"auto"` | [Custom images](#stat-images) with a built-in logo fallback. Use `"pixel-art"` for the built-in logo only, or `"off"` to hide the logo. |
| `stat.kitty` | `true` | Use Kitty graphics when supported. Set to `false` to render the same images with text characters. |
| `radio.enabled` | `true` | Enable RADIO and audio playback. |
| `quest.enabled` | `false` | Enable DATA > QUEST and the agent's TODO instructions. |
| `terminals` | `{}` | Programs to run in [terminal panels](#terminal-panels). |
| `pages` | `[]` | Inner tabs to add or replace. See [terminal panels](#terminal-panels). |

Disabled features skip loading and initializing their dedicated modules.

A setting that is not right keeps its default, and the others are used. Pi starts
anyway, and Pie-Boy shows a warning naming the file and what was not used: an
unknown setting, a wrong value, a key written twice in one object (the later one is
used), a file that cannot be parsed (then all defaults are used; the warning gives the
line and column), keys that cannot work as written (below), a terminal that is not
right (it is left out), or a mistake in an entry of `pages` (see [Pages](#pages)).
Without a UI (print mode), the warning goes to stderr.

### QUEST

QUEST uses `pie-boy/TODO.md` in Pi's agent directory. Enabling it creates the file
if needed, with a note at the top on how to write tasks. The agent is told where the
file is, when to add or remove tasks, and to follow that note.

### Keybindings

Add `keybindings` to `pie-boy/config.json` to change Pie-Boy's shortcuts:

```json
{
  "keybindings": {
    "pieBoy.focus.toggle": ["alt+o", "alt+i"],
    "pieBoy.panel.maximize": []
  }
}
```

The format follows Pi's `keybindings.json`: a key string or array replaces an
action's default keys, and `[]` removes its keyboard shortcuts. Omitted actions
keep their defaults. See [keybindings.ts](keybindings.ts) for all action IDs and
default keys.

The warning also tells keys that cannot work as written: two actions on one key where
both are read (only one of them runs), a tab or focus key that types a character (the
editor could not type it), a tab or focus key that is also one of Pi's, and a panel
key that Pi takes before the panels (such as `escape` or Pi's scrolling keys).

Pi's own bindings, such as scrolling and text editing, still use Pi's
`keybindings.json`.

### Terminal panels

Run any terminal program, such as lazygit, lazydocker or a shell, in an inner tab.
`terminals` names the programs; each becomes a panel named `term:<name>`.
`pages` places panels on inner tabs:

```json
{
  "terminals": {
    "lazygit": { "command": "lazygit" },
    "lazydocker": { "command": "lazydocker" },
    "shell": { "theme": "native" }
  },
  "pages": [
    { "tab": "DATA", "label": "GIT", "layout": "term:lazygit" },
    { "tab": "DATA", "label": "DOCKER", "layout": "term:lazydocker" },
    { "tab": "TERM", "label": "SHELL",
      "layout": { "minWidth": 160,
                  "wide": { "row": ["transcript", { "panel": "term:shell", "size": "45%" }] },
                  "narrow": "term:shell" } }
  ]
}
```

The example replaces the built-in DATA > GIT (diffs and history) with lazygit; give
it another label to keep both. It expects lazygit and lazydocker to be installed;
a panel whose program cannot start says why.

A terminal takes `command`, optional `args`, and an optional `theme` (see
[Colors](#colors)). Without `command`, it runs your shell, so one config works on
every machine: `SHELL` if it is set, else PowerShell on Windows (PowerShell 7
first) and your login shell elsewhere (then `/bin/sh`). `args` needs `command`,
since arguments differ from shell to shell. A terminal's name starts with an ASCII letter or digit and
contains only ASCII letters, digits, `-` and `_`. Programs start in Pi's working
directory.

#### Pages

An entry in `pages` with the same `tab` and `label` as an existing inner tab
replaces that inner tab. Otherwise, it is added after the tab's last inner tab.
`tab` must name a tab that is shown: TERM, STAT, INV, DATA, MAP, and RADIO while
`radio.enabled` is `true`. An inner tab has one entry; a second one for it is left
out. What an entry that replaces an inner tab leaves out (`layout`, `focus`,
`primary`) is kept from that inner tab.

`layout` uses the same format as [layout.ts](layout.ts), so it can combine
terminals with built-in panels such as `transcript`. A `size` is a share of the
terminal's width (in a row) or height (in a column). Parts without `size` share
equally what the others leave of it, and the last of them takes what the inner tab
has left (in a column, less than the terminal's height); if every part has a `size`,
the last one takes the rest. A panel appears at most once in a layout (`wide` and
`narrow` may both have it). The panels of a feature that is turned off (QUEST,
RADIO) are not there to place; to hide THINKING or the tool log in TERM > CHAT, give
CHAT a layout without them.

A mistake in an entry stays where it is, so that the rest of the inner tab (the
transcript, for one) is still shown, and the warning says what it is: a panel that
is not there shows NO PANEL in its place, a part written wrong (or a panel named
twice) shows LAYOUT ERROR in its place, a new inner tab without a layout shows
LAYOUT ERROR, and a `size`, `minWidth`, `focus` or `primary` that is not right is
ignored. An entry naming no inner tab (no `tab` or `label`) or a tab that is not
there is left out. Entries for RADIO wait, untold, while RADIO is off.

`primary` names the panel that Pi's scrolling keys (PageUp, PageDown and the rest)
scroll while you type; with a list, the first one on screen.

Dragging the rule between two panels (or the title line of the lower one) writes
the new `size` to the inner tab's entry in the config file; the last size saved
wins. A part without a `size` gets one. An entry without a layout gets the one on
screen. A built-in inner tab without an entry is first added to the end of `pages`
with its layout (in a new `config.json` if there is no config file); its layout then
no longer follows changes to the built-in one. A size replaces the old one as it was
written; in a YAML file, giving a size to a part that had none, or adding or
replacing a layout, writes the whole file again. A rule with parts without `size` on
both sides beyond its neighbours does not move; give one of them a `size`.

`focus` says who has the keys when you switch to the inner tab: `"editor"` (the
chat input) or `"panels"`. Without it, the chat input has them on an inner tab that
shows the transcript, and the panels on any other inner tab. For example, this
opens TERM > CHAT with the panels selected:

```json
{ "pages": [{ "tab": "TERM", "label": "CHAT", "focus": "panels" }] }
```

#### Running programs

A program starts the first time its panel is shown. It keeps running while you
are on other tabs. It stops when Pi exits, when the session changes, or when
Pie-Boy reloads; it starts again the next time its panel is shown. When a program
exits, its last screen stays; press Enter in the panel to start it again.

#### Keys

With the default keybindings: when the panels have the keys (see `focus` above, or
press Alt+O), a selected terminal receives every key, including Esc, Ctrl+C, Tab
and Pi's shortcuts, except Pie-Boy's keys that switch tabs and inner tabs (Alt+1–6,
Alt+J/K/H/L) and Alt+O,
which returns to the chat input. Press Alt+O before pressing Esc to stop the
agent. Tab, which otherwise selects the next panel of an inner tab, also goes to
the terminal, so while a terminal is selected, no key selects another panel of the
same inner tab, though a click on another terminal panel selects it (see Mouse).
Put each terminal on an inner tab of its own, with panels you do not need to
select, or with other terminals you select with the mouse.

#### Mouse

A click in a terminal panel gives the terminal the keys. A program that turns the
mouse on (lazygit, htop, vim with `mouse=a`, …) gets three kinds of mouse input in
its panel:

- clicks, each as a press and a release of the left button (Pi reads the back
  button as the left one, so its clicks come as left clicks);
- the wheel;
- the pointer moving with no button held, if it asks for that, when Pi runs
  outside tmux, GNU Screen and Zellij (inside them, Pi does not report it).

Dragging selects text in the panel, as elsewhere in Pi, whatever the program. The
program does not get drags or the right and middle buttons, nor the second or third
click of a quick double or triple click when Pi takes it to select a word or a line,
as it does elsewhere. Where the program does not get the wheel, the wheel scrolls
as elsewhere in Pi.

A program that asks only for presses (mode 9) gets each click as a press, and not
the wheel. A program that uses the legacy encoding instead of the SGR encoding
(mode 1006) gets nothing past column or row 223, and on Windows nothing past column
or row 95 (ConPTY passes only UTF-8 text to the program). Modes 1005 and 1015 are
not supported: a program that asks for one of them without mode 1006 gets the
legacy encoding. A program that asks for the mouse in pixels (mode 1016) gets none
of it, as if it did not turn the mouse on.

#### Colors

`"theme": "pie-boy"` (the default) maps the program's colors to Pi theme tokens.
Red, green and yellow text use `error`, `success` and `warning`; blue, magenta and
cyan text use `accent`; white text uses `text`, and black text uses `dim`. Bright
colors map like their normal counterparts. Red and green backgrounds use
`toolErrorBg` and `toolSuccessBg`; black backgrounds are left unpainted, and other
colored backgrounds use `selectedBg`. 256-color and RGB colors map like the nearest
of the 16 basic colors. `"native"` keeps the program's own colors. With either
setting, text without a color uses the Pi theme's text color.

#### node-pty

Terminals use [node-pty](https://github.com/microsoft/node-pty) 1.2.0-beta.19, an
optional dependency, set up on Windows as VS Code sets it up (with node-pty's own
ConPTY). It includes prebuilt binaries for Windows, macOS and Linux (x64 and
arm64); elsewhere, npm compiles it during installation, which needs a C++
toolchain. Windows versions without ConPTY are not supported (this node-pty has
no winpty). Without node-pty, terminal panels show why they cannot start.

A bare `command` is looked up on `PATH` before it starts; one that is not there
fails with "command not found". On Windows the lookup uses `PATHEXT`, so `"bash"`
may find WSL's `bash.exe` before Git Bash; use a full path to choose one, or leave
`command` out for your shell.

### STAT images

Place animated GIF or WebP files in `pie-boy/assets` in Pi's agent directory to
customize the STAT logo. These files are used when `stat.art` is `"auto"`.
pie-boy looks at the folder when STATUS comes on screen and every second while it
is shown, so added, replaced and removed files show without `/reload`.

- `logo.*`: Fallback image.
- `logo-standby.*`: Idle.
- `logo-tool.*`: Running a tool.
- `logo-done.*`: Work finished while the conversation was out of view.
- `logo-error.*`: Briefly shown after a tool fails while the agent is working.
- `logo-thinking.*`: Thinking.
