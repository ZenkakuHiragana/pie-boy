# Pie-Boy

[![CI](https://img.shields.io/github/actions/workflow/status/ZenkakuHiragana/pie-boy/ci.yml?branch=master&event=push&label=CI&style=flat-square)](https://github.com/ZenkakuHiragana/pie-boy/actions/workflows/ci.yml?query=event%3Apush)
[![Pi compatibility](https://img.shields.io/github/actions/workflow/status/ZenkakuHiragana/pie-boy/pi-compatibility.yml?branch=master&event=schedule&label=Pi%20compatibility&style=flat-square)](https://github.com/ZenkakuHiragana/pie-boy/actions/workflows/pi-compatibility.yml?query=event%3Aschedule)

A Pip-Boy-style terminal UI for [Pi Coding Agent](https://pi.dev/) that lets you
inspect the agent's tools, context and token usage alongside your conversation.

[Install](#installation) · [Controls](#controls) · [Tabs](#tabs) · [Customize](#customization)

## Installation

- Pi Coding Agent in full-screen mode (tested with Pi 1.12.0)
- Node.js 22.22.2 or later in the 22.x series, 24.15.0 or later in the 24.x series, or 26+
- A terminal at least 80 columns wide and 14 rows tall

```bash
pi install npm:pie-boy
```

Start Pi or run `/reload` in an open session. For the green theme shown below,
select `pipboy-bright` in `/settings`.

## Controls

| Default keys | Action |
| --- | --- |
| Alt+O | Switch keyboard focus between the editor and the panels |
| Alt+J / Alt+K | Next / previous outer tab |
| Alt+H / Alt+L | Previous / next inner tab |
| Tab / Shift+Tab | Next / previous panel when the panels have focus |
| Z | Maximize or restore the selected panel |

Drag a divider with the mouse to resize the panels.

## Tabs

| Shortcut | Outer tab | What you can do |
| --- | --- | --- |
| Alt+1 | [TERM](#term) | Follow the conversation and tool calls |
| Alt+2 | [STAT](#stat) | Check usage and see what went into the last model call |
| Alt+3 | [INV](#inv) | Inspect the current prompt, tools and skills |
| Alt+4 | [DATA](#data) | Track tasks, switch models and browse extensions |
| Alt+5 | [MAP](#map) | Explore conversation branches and resume sessions |
| Alt+6 | [RADIO](#radio) | Play music from YouTube |

### TERM

- **CHAT** shows the conversation alongside thinking and tool calls.
- **LOG** shows the history of tool calls.

![TERM — Chat transcript, thinking and tool log](https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/docs/screenshots/term.png)

### STAT

- **STATUS** shows context usage, cache hit rate and, when available, 5-hour and weekly limits.
- **DETAIL** shows token counts and response history. Use Left/Right or H/L to compare the current loadout, session context and last model input.
- **EFFECTS** shows how the prompt, tools and messages changed while Pi prepared the last model input.

![STAT — Context usage and the Pi logo](https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/docs/screenshots/status.png)

![STAT — Context breakdown and response history](https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/docs/screenshots/detail.png)

### INV

- **PROMPT** breaks down the current system prompt by token count.
- **TOOLS** shows tool definitions, including MCP and extension tools.
- **SKILLS** shows skill definitions.

![INV — System prompt and token counts](https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/docs/screenshots/prompt.png)

![INV — Tool definitions](https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/docs/screenshots/tools.png)

### DATA

- **QUEST** lets you track tasks and mark them complete. [Enable it in your config](#configuration).
- **MODELS** lets you browse and switch models, like `/model`.
- **EXTENSIONS** lists enabled and disabled extensions.

![DATA — Quests and subgoals](https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/docs/screenshots/data.png)

### MAP

- **TREE** lets you explore conversation branches and preview messages, like `/tree`.
- **SESSIONS** lets you browse and resume saved sessions, like `/resume`.

![MAP — Conversation tree and message preview](https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/docs/screenshots/map.png)

### RADIO

- **STATIONS**: Tune in to a saved station.
- **SEARCH**: Play songs and playlists from YouTube Music. Save playlists as stations.
- **OUTPUT**: Choose an audio device.

![RADIO — Saved stations and playback panel](https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/docs/screenshots/radio.png)

## Customization

[Configuration](#configuration) · [Keybindings](#keybindings) · [Terminal panels](#terminal-panels) · [Inner tabs](#inner-tabs) · [STAT images](#stat-images)

### Configuration

Create `pie-boy/config.json` in Pi's agent directory (`~/.pi/agent` by default).
Run `/reload` after editing it.

For example, this enables **DATA > QUEST** and adds editor completion for settings,
keybindings and panel names:

```json
{
  "$schema": "https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/config.schema.json",
  "features": { "quest": true }
}
```

QUEST is off by default. Enabling it also asks the agent to maintain your task
list in `pie-boy/TODO.md`. To edit tasks by hand, follow the instructions at the
top of that file.

To disable RADIO, set `features.radio` to `false`.

You can use `config.jsonc`, `config.yaml` or `config.yml` instead. For YAML
completion, put this comment on the first line:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/ZenkakuHiragana/pie-boy/master/config.schema.json
```

### Keybindings

Set an action to a key, a list of keys or `[]` to unbind it. This example
adds Alt+I as a second focus shortcut and unbinds Z:

```json
{
  "keybindings": {
    "focus.toggle": ["alt+o", "alt+i"],
    "panel.maximize": []
  }
}
```

Change Pi's own shortcuts in `keybindings.json` in Pi's agent directory, not in `pie-boy/config.json`.

### Terminal panels

To run a program inside a tab, name it in `terminals` and use `terminal:<name>`
in the inner tab's layout. This adds **DATA > GIT** if you have lazygit on your PATH:

```json
{
  "terminals": {
    "git": { "command": "lazygit" }
  },
  "tabs": {
    "DATA": {
      "GIT": { "layout": "terminal:git" }
    }
  }
}
```

Programs start in Pi's working directory. Use `args` for command-line arguments.
Omit `command` to run your shell. Set `theme` to `"native"` to keep the program's
colors instead of using Pi's theme.

### Inner tabs

Under `tabs`, give the outer tab name, then the inner tab name. Use a new
inner tab name to add a page or an existing one to replace its layout.

This example adds **TERM > WORK**. At 160 columns or more, usage and the
conversation are on the left and lazygit is on the right. On narrower screens,
usage is above lazygit.

```json
{
  "terminals": {
    "git": { "command": "lazygit" }
  },
  "tabs": {
    "TERM": {
      "WORK": {
        "layout": {
          "minWidth": 160,
          "wide": {
            "leftToRight": [
              {
                "topToBottom": [
                  { "panel": "usage", "size": "20%" },
                  "transcript"
                ]
              },
              { "panel": "terminal:git", "size": "45%" }
            ]
          },
          "narrow": {
            "topToBottom": [
              { "panel": "usage", "size": "20%" },
              "terminal:git"
            ]
          }
        }
      }
    }
  }
}
```

`size` is a share of the parent's width in `leftToRight` or height in
`topToBottom`. Parts without a size share the rest.

### STAT images

To replace the Pi logo, put `logo.gif` or `logo.webp` in `pie-boy/assets`
in Pi's agent directory. You can also add animations for individual states:

- `logo-standby.*`: Idle.
- `logo-thinking.*`: Thinking.
- `logo-tool.*`: Running a tool.
- `logo-error.*`: A tool just failed.
- `logo-done.*`: Work finished while the conversation was out of view.
