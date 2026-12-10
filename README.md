<p align="center"><img src="docs/logo.svg" alt="Deckard: agent session control" width="640"></p>

# Deckard

**Your Claude Code sessions on an Elgato Stream Deck.** Every session gets a key that shows what it is doing.
Sessions that need you blink amber, finished ones turn green, and you can answer permission prompts and
multiple-choice questions straight from the keys, without hunting for the right window.

- **See everything at a glance.** One key per session: what it is running (`Bash 3m`), how full its context window
  is, whether subagents are busy, whether it has stalled or keeps failing.
- **Know what happened.** A finished key says how the turn ended ("pushed main; 63 tests green"), turns red on an
  API error such as a rate limit, and your plan usage (5-hour and weekly) sits on the Inbox key.
- **Answer from the deck.** Yes / Always / No for permission prompts, one key per option for questions. The
  on-screen dialog stays live; whichever answers first wins.
- **Jump to the session.** Press a key to bring its window to the front: the Claude desktop app, the right Windows
  Terminal tab, or your editor.
- **Catch up quickly.** Brief writes a one-page walkthrough of a session (what needs you, what was done, what is
  verified, what's next) without interrupting it. Diff shows its uncommitted changes.
- **Start new sessions** in any project you have used Claude Code in, or **resume** a past one.

Built for the Stream Deck MK.2 (5x3 keys) on Windows.

## Requirements

- Windows 10 or 11 (macOS is listed in the manifest, but window focus and opening briefs and diffs need the Windows
  helper)
- [Stream Deck](https://www.elgato.com/downloads) 7.1 or later, and a 5x3 Stream Deck (MK.2 or Original)
- [Claude Code](https://claude.com/claude-code), in a terminal or the Claude desktop app
- [Node.js](https://nodejs.org) 22.7 or later (to build, and to run the hook)

## Install

1. **Build the plugin.**
   ```powershell
   git clone https://github.com/mhelleborg/deckard.git
   cd deckard
   npm install
   npm run build
   ```
2. **Add it to Stream Deck.** This turns on developer mode and links the plugin folder:
   ```powershell
   npx streamdeck dev
   npm run link
   ```
   Stream Deck now lists **Deckard** with two actions, and installs a profile called **Deckard**.
3. **Connect Claude Code.** Merge the `hooks` from
   [`hooks/claude-settings.example.json`](hooks/claude-settings.example.json) into your `~/.claude/settings.json`,
   replacing `X:/git/deckard` with the folder you cloned into. Keep the `"timeout": 600` on `PermissionRequest`:
   that is how long a prompt can wait for the deck. Sessions started after this show up on the deck.
   The example also sets `statusLine`, which is how the deck learns your plan usage. If you already have a status
   line, keep it by putting its command after `--`:
   `node X:/git/deckard/hooks/deckard-statusline.mjs -- <your status line command>`.
4. **Put the Inbox key in your own profile.** In the Stream Deck app, drag **Deckard → Inbox** onto any key.

The hook is harmless when the plugin is not running: it exits at once and Claude Code carries on as usual.

## Using it

### The Inbox key

Sits in your normal profile and shows how many sessions need you (amber, blinking), how many finished turns you
have not looked at (green), or that a brief is ready (violet). Press it to switch the deck to the Deckard panel; if
exactly one prompt is waiting, you land right on it. The top-left key takes you back to your profile.

### The Deckard panel

Each session has a key, and sessions keep their key, so you learn where things are.

| Colour | Meaning |
|---|---|
| amber, blinking | needs you: a permission prompt or a question |
| green with a diamond | finished, and you have not looked yet |
| red with a diamond | the turn ended on an API error (rate limit, server error, ...) |
| cyan | working |
| rose | stalled (working, but nothing has happened for 5 minutes) or struggling (its last 3 tool calls failed) |
| grey | idle |

The key also shows the running tool and how long the turn has taken (`Bash 3m`, `done 12m`, `compacting`), a thin
bar for how full the context window is (amber from 70%, red from 85%), and a badge when subagents are running.
Until you look at a finished session, its key also says what happened: the Claude desktop app's one-line summary of
the turn, or the first sentence of the session's closing message. `your call` means it wants something from you;
`done · 2 bg` means work it started in the background is still running. With
more sessions than keys, sessions are grouped into project folders (worktrees count as their repository).

- **Press** a session: opens its prompt if one is waiting, or its new brief, otherwise brings its window to the front.
- **Hold** a session (about a third of a second): opens its menu with **Brief**, **Focus**, **Diff** and **Context**, plus
  **Answer** while a prompt is open, and **End** (top right) for terminal sessions: after you confirm, it stops Claude
  Code and closes its Windows Terminal tab (a tab split into panes stays open). Restore session brings it back. The
  bottom row says what the session is doing right now (including calls that keep failing and calls auto mode
  blocked), or how its last turn ended: the whole closing message, or the error.
- **New session** (bottom right): pick a project folder to start `claude` there in a new Windows Terminal tab, in the
  window your terminal sessions are in (the one used most recently). The number on a folder is how many sessions
  already run there. Hold a folder to resume one of its past sessions instead.
- **Restore session** (next to New session): past sessions that are not running, newest first, across all folders.
  The key after Back filters them by project folder. Press one to resume it (`claude --resume` in a new Windows
  Terminal tab, or the Claude desktop app for sessions it hosts).

### Answering prompts

Permission prompts get **Yes**, **Always** (adds the allow rule Claude Code suggests; it never changes your
permission mode) and **No**, kept apart from Yes. Questions get one key per option with its description underneath;
for multi-select questions, toggle the options and press **Send**. The session key next to Back brings the session's
window up if you want to read more first. Answer on screen instead and the deck notices and closes the prompt.

Sessions in auto mode, or with permissions already granted, don't ask, so there is nothing to answer on the deck.

### Briefs

**Brief** answers "what is this session doing, and does it need me?" It writes a page with:
- what needs you, with the options and a suggestion (click an option to copy it as a reply),
- what you asked for, quoted, and where the session deviated,
- what was done, with the diffs and outputs to expand,
- what is verified and what is not,
- what comes next.

A read-only copy of the session writes it in the background, so the session itself keeps working. The key spins
while it writes (usually under a minute), then pulses violet, and so do the session key and the Inbox. Press to
open it in your browser. Press again any time to reopen the latest brief; hold the key to write a fresh one.

Each brief is one model call over the session's whole conversation, billed like any Claude Code usage. For
terminal sessions it reuses the session's prompt cache, which makes it cheap if the session was active in the
last hour. For long Claude desktop app sessions it costs about as much as reading the whole conversation again
(around $2 for a very long session). The page's footer says what it cost.

Briefs are kept in `~/.deckard/briefs`: the latest one per session, and those of ended sessions for a day.

### Plan usage

With the status line set up (see Install), the Inbox key and the Exit key on the Deckard panel show how much of your
plan you have used: `5h 41% · 7d 12%`, with a bar along the bottom (amber from 70%, red from 90%). Once the 5-hour
window is 70% used, the time until it resets is shown instead of the weekly figure. The status line comes from
terminal sessions; sessions in the Claude desktop app may not report it.

### Diff and Context

**Diff** opens the session's uncommitted changes, new files and unpushed commits as a page. It is plain git, instant
and free; the pages are deleted after 10 minutes. **Context** shows how full the session's context window is, how it
grew (dips are compactions), and roughly how many turns are left before it compacts.

## Window focus

- **Claude desktop app:** the app opens the session.
- **Windows Terminal:** the window comes to the front and the session's tab is selected. To find the tab, Deckard
  changes its title for about 0.2 s. Tabs with a fixed title (renamed tabs, or `suppressApplicationTitle`) and
  sessions in a background split pane only get their window focused.
- **Other terminals and editors:** the window comes to the front.

## Configuration

Settings are environment variables read by the plugin. Set them for your user (for example
`setx DECKARD_STALL_MIN 10`) and restart Stream Deck.

| Variable | Default | What it does |
|---|---|---|
| `DECKARD_STALL_MIN` | `5` | minutes without activity before a working session counts as stalled |
| `DECKARD_CONTEXT_LIMIT` | 1M for Claude 5 and `[1m]` models, else 200k | context window size used for the bar |
| `DECKARD_AUTOSWITCH` | off | `1`: switch decks to the Deckard panel when the plugin starts |
| `DECKARD_PORT` | `47800` | port of the plugin's local server (set `DECKARD_URL` for the hook to match) |

`~/.deckard/projects.json` pins, hides and adds folders in the New session list, and sets the launch command
(resuming appends `--resume <id>` to it):

```json
{ "pinned": ["X:/git/deckard"], "hidden": ["X:/old"], "launch": ["wt.exe", "-w", "0", "nt", "-d", "{dir}", "claude"] }
```

## Privacy and safety

- Everything stays on your machine. The plugin listens only on `127.0.0.1` and rejects requests that don't come
  from the hook, so a web page can't send it events or answers.
- The deck can approve a prompt but never switches your permission mode.
- Briefs are written by a copy of the session that can only read files and run read-only git commands. Brief and
  diff pages can't load anything from the network.

## Troubleshooting

- **No sessions on the deck:** check the hooks are in `~/.claude/settings.json` with the right path, then start a
  new session. http://127.0.0.1:47800/state should list it; http://127.0.0.1:47800 has a simulator of the panel.
- **Prompts don't show up:** the session may be in auto mode, or already allowed to do it. Check that
  `PermissionRequest` has `"timeout": 600`.
- **The wrong window or tab comes up:** see [Window focus](#window-focus) for what can and can't be found.
- **A brief fails:** `claude` must be on your PATH. The plugin log says why:
  `%APPDATA%\Elgato\StreamDeck\Plugins\dev.deckard.sdPlugin\logs\`.

## Uninstall

Remove the Deckard entries from the `hooks` in `~/.claude/settings.json`, then run
`npx streamdeck unlink dev.deckard`. Delete `~/.deckard` to remove saved state and briefs.

## Contributing

[docs/design.md](docs/design.md) describes the deck's design. [AGENTS.md](AGENTS.md) covers the code layout, how to
test changes, and the rules to keep; it is written for coding agents, but works for people too.

## License

[MIT](LICENSE)
