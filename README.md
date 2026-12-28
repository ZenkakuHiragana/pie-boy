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
- You can drag the rule with the mouse to resize the panels.

## Features

### TERM

- CHAT: The conversation, with thinking and tool-log panels.
- LOG: Tool execution history.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/81bc6ca1-5a59-431f-8bfd-460f7c06b828" />

### STAT

- STATUS: Context usage, cache hit rate, and 5-hour and weekly limits.
- DETAIL: Usage and response history. Use Left/Right or h/l to compare the current loadout, session context, and last model input.
- EFFECTS: Changes to the prompt, tools, and messages observed while preparing the last model input.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/0a9a6b1a-e60e-4806-8f6a-0d5b466b0ff2" />

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/cda78e9f-47d9-4f9b-ab3a-84cc16f01d11" />

### INV

Inspect the agent's current loadout.

- PROMPT: System prompt and its token breakdown.
- TOOLS: Tool definitions, including MCP and extension tools.
- SKILLS: Skill definitions.

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/a3acc9e6-97b0-4f7a-bb72-e4c121aa5d77" />

<img width="1325" height="766" alt="image" src="https://github.com/user-attachments/assets/08ab93ee-778f-4e23-bfed-b6ef25b0cdd1" />

### DATA

- QUEST: A local TODO list, disabled by default. See [QUEST](#quest).
- MODELS: Browse and switch models, like `/model`.
- EXTENSIONS: Browse enabled and disabled extensions.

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

| Setting         | Default  | Description                                                                                                                             |
| --------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `stat.art`      | `"auto"` | [Custom images](#stat-images) with a built-in logo fallback. Use `"pixel-art"` for the built-in logo only, or `"off"` to hide the logo. |
| `stat.kitty`    | `true`   | Use Kitty graphics when supported. Set to `false` to render the same images with text characters.                                       |
| `radio.enabled` | `true`   | Enable RADIO and audio playback.                                                                                                        |
| `quest.enabled` | `false`  | Enable DATA > QUEST and the agent's TODO instructions.                                                                                  |
| `terminals`     | `{}`     | Programs to run in [terminal panels](#terminal-panels).                                                                                 |
| `pages`         | `[]`     | [Inner tabs](#inner-tabs) to add or replace.                                                                                            |

A mistake in the file does not stop Pi: Pie-Boy shows a warning saying what it did
not use, and uses the defaults instead.

### QUEST

QUEST uses `pie-boy/TODO.md` in Pi's agent directory. Enabling it creates the file
if needed, with a note at the top on how to write tasks. The agent is told where the
file is, when to add or remove tasks, and to follow that note.

### Keybindings

Add `keybindings` to the config file to change Pie-Boy's keys. A key or a list of
keys replaces the defaults, and `[]` removes them:

```json
{
  "keybindings": {
    "pieBoy.focus.toggle": ["alt+o", "alt+i"],
    "pieBoy.panel.maximize": []
  }
}
```

With the [schema](#configuration), your editor completes the action names.

Pi's own keys, such as scrolling and text editing, are set in Pi's
`keybindings.json`.

### Terminal panels

`terminals` names programs to run. Each becomes the panel `term:<name>`, which
`pages` places on an inner tab like any other panel (see [Inner tabs](#inner-tabs)):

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
    {
      "tab": "TERM",
      "label": "SHELL",
      "layout": {
        "minWidth": 160,
        "wide": {
          "row": ["transcript", { "panel": "term:shell", "size": "45%" }]
        },
        "narrow": "term:shell"
      }
    }
  ]
}
```

This adds DATA > GIT with lazygit, DATA > DOCKER with lazydocker, and
TERM > SHELL with your shell beside the conversation.

A terminal has these keys:

- `command`: the program to run. Without it, your shell: `SHELL` if it is set, else
  PowerShell on Windows and your login shell elsewhere.
- `args`: its arguments, as an array of strings.
- `theme`: `"pie-boy"` (the default) replaces the program's colors with the Pi
  theme's colors (red with its error color, green with its success color, and so
  on); `"native"` keeps the program's own colors.

Programs start in Pi's working directory.

### Inner tabs

Each entry in `pages` sets up one inner tab:

| Key       | Meaning                                                                                                                                                                            |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tab`     | The tab it is on: TERM, STAT, INV, DATA, MAP or RADIO.                                                                                                                             |
| `label`   | Its name. An entry with the label of an existing inner tab replaces it; otherwise it adds one.                                                                                     |
| `layout`  | Which panels it shows, and where, as in the [example](#terminal-panels).                                                                                                           |
| `focus`   | Who has the keys when you switch to it: `"editor"` (the chat input) or `"panels"`. By default, the chat input on an inner tab that shows the transcript, and the panels elsewhere. |
| `primary` | The panel that Pi's scrolling keys (PageUp, PageDown and the rest) scroll while you type.                                                                                          |

An entry that replaces an inner tab keeps what it leaves out, so
`{ "tab": "TERM", "label": "CHAT", "focus": "panels" }` changes only who has the keys.

The panels are `term:<name>` for each terminal, and the built-in panels, by the inner
tab that shows them:

| Inner tab         | Panels                                                     |
| ----------------- | ---------------------------------------------------------- |
| TERM > CHAT       | `transcript`, `thinking`, `toollog`, `tools` (narrow form) |
| TERM > LOG        | `toollog`                                                  |
| STAT > STATUS     | `vitals`                                                   |
| STAT > DETAIL     | `context`, `usage`, `history`                              |
| STAT > EFFECTS    | `effectlist`, `effectdetail`                               |
| INV > PROMPT      | `promptparts`, `prompttext`                                |
| INV > TOOLS       | `toollist`, `tooldetail`                                   |
| INV > SKILLS      | `skilllist`, `skilltext`                                   |
| DATA > QUEST      | `questlist`, `questdetail`                                 |
| DATA > MODELS     | `modellist`, `modeldetail`                                 |
| DATA > EXTENSIONS | `extensions`                                               |
| MAP > TREE        | `tree`, `location`                                         |
| MAP > SESSIONS    | `sessions`                                                 |
| RADIO             | `stations`, `radiosearch`, `radiooutput`, `nowplaying`     |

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
