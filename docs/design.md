# Deckard UX design

## Entry point: the Inbox key

`Deckard → Inbox` is placed once in the user's own profile. It shows how many sessions need you
(amber, blinking when > 0), then how many turns ended on an API error (red), then a new brief (pulsing violet), then
how many finished turns are unseen (green), then stalled or struggling sessions (rose). When plan usage is known
(see *Plan usage*), a thin bar along its bottom shows the fullest plan window, and the all-clear face also says it in
words. Pressing it switches the deck to the Deckard profile: straight into the prompt when exactly one
prompt is pending, otherwise to Home. With no prompts and exactly one new brief, it opens the brief instead.

It wears the Deckard eye. All clear: the full logo with a calm cyan iris, and `2 working` / `3 idle` under it. When
something is to report, the eye moves to the top with its iris in that state's colour, over the count and a label
(`3` / `NEED YOU`); for needs-you and briefs the key floods and the iris pulses with the blink.

## Look

Cyberpunk, after the logo (`docs/logo.svg`): near-black keys tinted by status, neon frames with two cut corners and
brackets on the other two, a status strip along the top, faint scan lines, and Bahnschrift (a DIN-style face that
ships with Windows 10 and 11; Segoe UI otherwise). Small labels are upper case and tracked out. Status hues keep
their meaning (amber needs you, green done, red failed, cyan working, rose stalled, grey idle, violet briefs, teal new
session, indigo restore); only needs-you floods the whole key, so it can be spotted across a room. Empty keys show a
faint eye. Glow is faked with a wider, faint stroke: keys use no SVG filters, masks or clip paths, which Stream Deck's
renderer may not support.

The logo is drawn in `src/logo.ts`; `npm run logo` regenerates the README lockup, the action-list icons, the default
key images and the marketplace PNGs from it.

## The Deckard profile (5x3)

Every key is the same plugin action; the plugin draws a *view* across all of them.
Key 0 (top left) is always navigation: **Exit** on Home (back to the previous profile), **Back** elsewhere.
Home's Exit key is the Deckard eye (iris amber and pulsing when something needs you, green when something is done,
cyan otherwise) over the counts, with a small exit glyph in its corner. It also carries plan usage when it is known: `5h 41% · 7d 12%` under the counts, and the bar
along its bottom.

### Home

Sessions in **stable order** (first seen), so a session keeps its key while its colour changes. Moving keys
under your finger is the worst thing a physical deck can do, so urgency is shown by colour and blinking, never
by reordering.

When there are more sessions than keys, sessions are **grouped by project** (worktrees count as their repo).
A project with one session still shows that session directly; projects with several show a folder key with a
count and a diamond per session. If even that overflows, a pager key (next to the last) pages.

The **last key** is always **New session**: it opens the projects view. Starting a session is a different job
from watching the running ones, so it lives in its own view instead of mixing folders you could start in with the
sessions that are running. Next to it, **Restore session** opens the restore view, for the same reason. (Decks with
fewer than 6 keys have only New session.)

### Session key

- top: project (small), subagent badge · middle: desktop session title, first prompt, or folder name · bottom: status
- amber blinking + white diamond: needs you (prompt or question) · green + diamond: finished, unseen (`done 12m`:
  turn time)
- **what happened**: while a finished turn is unseen, the title shrinks to one line and two lines under it say how the
  turn ended. For sessions in the Claude desktop app that is the app's own one-line turn summary (it arrives a few
  seconds after the turn); otherwise the first sentence of the closing message. Once seen, the key shows just the
  title again; the session menu keeps the whole message.
- `your call` (status line of a green key): the desktop app's summary says the session wants something from you
- `done · 2 bg`: the turn ended but background work it started (shells, subagents, monitors) is still running
- red + diamond: **failed**, the turn ended on an API error (StopFailure); the status line says which (`rate limited`,
  `server error`, `auth failed`, `output limit`, ...)
- cyan, a light block moving along the top strip: working; status `Bash 3m` (running tool, turn time) or `working 3m`
- rose: **stalled**, working but no hook event and no transcript write for 5 minutes (`stalled 7m`): a hung command,
  a dead terminal, a stuck call. Not blinking: it needs a look, not an answer. The Inbox shows stalled sessions
  when nothing needs you.
- rose, `3× failed`: **struggling**, the main agent's last three tool calls all failed (PostToolUseFailure) with no
  success between them: going round in circles. Any successful call or the next turn clears it.
- interrupting a running tool (Esc) ends the turn on the deck too (grey), since no Stop event follows an interrupt
- `compacting` from PreCompact until the next event
- thin bar under the top strip: context window use (white, amber from 70%, red from 85%)
- grey: idle
- violet bar along the bottom, status line flashing "brief ready": a new brief is waiting

Press: if a prompt is pending, open it; if a new brief is ready, open the brief; otherwise **focus the session's
window** and mark it seen. Long press (≥ 0.35 s): the **session menu**.

### Session menu

```
[ back  ][ session ][ ===== title · status ===== ][  end  ]
[ brief ][  focus  ][  diff  ][ answer ][ context ]
[ ==== message / now / result / what you asked / folder ==== ctx % ]
```

The session key (next to back) shows its window too. **Answer** appears only while a prompt is open, at the end
of the row, so the keys before it never move. **Diff** writes a page with the uncommitted changes (against HEAD,
new files included) and unpushed commits, and opens it: git only, no model call, so unlike a brief it is free and
is written fresh on every press. When the status line reports them, the Diff key shows the lines the session has
added and removed (`+214 −37`).

The bottom banner shows the first of: the session's message (needs you); **Now**, what it is doing (the running
tool, subagents, `3 failed in a row: Bash (Exit code 1)`, `Auto mode blocked Bash: terraform destroy — Irreversible
Remote Destruction`); how the turn ended: **Failed** (the API error, on red), **Your call** (what the desktop app says
it wants), or **Result** (the desktop summary, then the closing message as plain text, then any background work still
running); what you asked; the folder.

**End** (top right, where a window's close button would be) appears only for sessions the deck can end: Claude Code
running in a terminal or editor, as its own `claude` process (not the desktop app, whose sessions are the app's to
close). It asks first:

```
[ back ][ session ][ ===== End session? · title ===== ]
[  End ][         ][         ][ cancel ]
[ ===== what ending does ===== ]
```

The confirming **End** sits away from the menu's End key, so a double tap cannot end a session; **Cancel** and Back
return to the menu. The bottom banner says what will happen, first warning when the session is working (its turn
stops mid-way) or has a prompt open (it goes unanswered). Ending: in Windows Terminal, when the session is the only
pane in its tab, the tab is closed (as its close button would, so Claude Code gets the close signal); a tab split into
panes stays open. A console window of its own (no Windows Terminal) closes once only the shells that started Claude
Code are left in it; terminals inside editors are never closed. In every case Claude Code and the processes it
started are ended, and the session leaves the deck at once (Home or the group it was opened from). The helper only
ever ends a process named `claude`. Restore session brings it back.

**Context** (last key of the row, informational): percentage of the window (white, amber from 70%, red from 85%),
`tokens / window`, a sparkline of the context size after each of the last 48 replies, scaled to the session's own
range so growth and compaction drops show, with a dashed line at the size of the last auto-compaction, a
compaction count (top right), and `~N turns left`: room before the last auto-compaction size (where it will likely
compact again), else before the window is full, at the average growth of the last five turns. `compact due` when
less than a turn is left. Until there are two turns to measure, the model is shown instead.

### Plan usage

The 5-hour and weekly plan limits, account-wide, come from Claude Code's status line: `hooks/deckard-statusline.mjs`
is registered as the `statusLine` command, passes `rate_limits` (and the session's cost and lines changed) to the
plugin, and prints a short status line (or runs the user's own status line command, given after `--`). Shown as
`5h 41% · 7d 12%`; once the 5-hour window is 70% used, the time until it resets replaces the weekly figure
(`5h 85% · 1h20`). Colour: calm, amber from 70%, red from 90%. A window that has reset since it was reported is
dropped, and so is anything over 12 hours old. The status line belongs to Claude Code's terminal UI; whether sessions
hosted by the Claude desktop app run it is not verified, so a deck that only sees desktop sessions may show no usage.

### Briefs

A brief is an HTML walkthrough of a session: *needs you* (decisions, questions, risks) first, then the goal in
your words with any deviations, what was done (grouped by purpose, with diffs to expand), what is and is not
verified, and the plan. It is written by a **fork** of the session (`claude -p --resume <id> --fork-session
--no-session-persistence`). The fork knows everything the session knows, its reasoning included, while the session
itself is untouched and keeps working.

**Prompt cache.** The fork is built to reuse the session's prompt cache: its first request must start with the same
bytes as the session's own (tools, system prompt, model, messages). So it passes no flag that changes the tool list
(`--tools`, `--strict-mcp-config`, `--disallowedTools`, `--json-schema` each caused a full miss when measured), uses
the session's model (read from the transcript), and relies on Claude Code's recorded system prompt. Read-only is
enforced by a PreToolUse guard hook (`scripts/brief-guard.mjs`: only Read, Grep, Glob and read-only git; its deny
wins over the user's own allow rules) plus `dontAsk`. The JSON schema goes in the prompt, at the end. Measured: a
fork of a multi-turn terminal session read 48,379 of 48,392 input tokens from cache. Desktop app sessions only share
the first ~50k (tools and system prompt): their messages are sent differently, so a brief of a long desktop session
pays for the conversation again. The cache lives an hour after the session's last request.

The fork is not saved and skips the Deckard hook. It returns JSON (schema in `brief-page.ts`) and the plugin renders it with a fixed template, so every brief has the same layout and all model
text is escaped (only `code`, **bold** and *em* survive). The page is saved to `~/.deckard/briefs` with a CSP that
blocks network access, and opened in the default browser.

The page: a header with the status, a one-line headline and counts (needs you, done, checks passing, unverified,
files); a sticky table of contents; **Needs you** cards (decision, question, risk, blocker, review) with the options
as buttons that copy a ready-to-paste reply, and a suggestion; the goal (your words quoted, how it was understood,
deviations); a timeline of done work with expandable diffs, commands and outputs (copy button, coloured diffs);
verified vs not verified; numbered next steps (blocked ones marked); files changed. Light and dark mode, narrow
screens, print (all evidence expanded). A banner warns when the brief is over 15 minutes old. `e` expands or
collapses all evidence. The footer says how long the fork took and what it cost.

Cleanup: a new brief replaces the session's previous file. Every hour (and at start) the plugin deletes briefs that no
live session points at once they are a day old, so at most one brief per live session is kept, plus those of sessions
that ended in the last day.

**Press opens the latest brief, however old; hold writes a new one.** Each brief costs one model call over the
session's whole context, so writing is never a side effect of wanting to read.

Brief key states: **Brief** (none yet: press to write) · **writing** with a spinner and elapsed time (typically
under a minute; a press meanwhile opens the previous brief) · **Brief ready**, pulsing violet until opened · **Open
brief** with its age (read, still current) · **Open brief** with an amber "hold: update" (read, and the session has
moved on since) · **Brief failed** (press to retry; a previous brief is kept if there was one).

### Prompt view

```
[ back ][ session ][ ======= question / tool banner ======= ]
[ opt1 ][  opt2   ][  opt3  ][  opt4  ][     brief      ]
[ desc1][  desc2  ][  desc3 ][  desc4 ][ send / progress ]     (questions)
[ ============== command / file / detail banner ============ ]  (permissions)
```

- Permission: **Yes** (key 5), **Always** (key 6, labelled with the rule it adds), **No** (key 8, kept apart from
  Yes). Always applies only Claude Code's allow-rule and directory suggestions; mode switches (accept edits, auto)
  are never made from the deck.
- Question: up to 4 options with their descriptions under them. Single-select answers on press and moves to
  the next question; multi-select toggles, then **Send**.
- The **session key** (next to back) focuses the session window; the prompt stays answerable on the deck and on
  screen. The **Brief** key sits at the end of the answer row, for a walkthrough before deciding.
- Banners flow text key by key (never splitting a word across the gap between keys); commands use a monospace
  font.
- The screen dialog is shown at the same time; whichever answers first wins. If it is answered on screen, the
  deck view closes by itself.

### Folder view

Back + the project's sessions, same session keys as Home.

### Projects view

```
[ back ][ project ][ project ][ project ][ project ]
[ project ] …                                      [ pager ]
```

Folders Claude Code has been used in: pinned ones first (`~/.deckard/projects.json`), then most recently used.
Each key: folder name, parent path, a teal "+" (this starts something), and how many sessions run there now.
Press starts `claude` in that folder in a new terminal tab and goes back to Home, where the new session shows up
with its first hook event. With Windows Terminal, the tab opens in the window of the terminal session used most
recently (that window is brought up first, so `wt -w 0` picks it): sessions stay together in one window instead of
following whichever window had focus last. Resuming in a terminal (restore view) does the same. A second press on
the same folder within 4 s is ignored, so a double tap does not start two sessions. Long press opens the restore view
filtered to that folder.

### Restore view

```
[ back ][ filter ][ past ][ past ][ past ]
[ past ] …                       [ pager ]
```

Past Claude Code sessions that are not running now, most recently used first: the transcripts under
`~/.claude/projects` (the newest 120; `claude -p` and SDK runs, sessions without a prompt, and temp/app-data folders
are left out, worktrees are kept). Each key, in indigo with a history clock (this brings something back): project
(and worktree), the session's title (its `/rename` title, else Claude Code's own, else the first prompt), and how
long ago it was last used. Press resumes it and goes back to Home: `claude --resume <id>` in its folder in a new
terminal tab, or, for a session the Claude desktop app hosts (not archived), the app's deep link. The same 4 s
double-tap guard applies.

The **filter** key (next to back, fixed while paging) shows the folder shown ("all folders" or a project name) and
the count. Press it for the folder picker: **All folders** first, then every project folder with past sessions
(a worktree counts for its repository) and how many; the current choice is outlined. Picking one returns to the
restore view with that filter; Back from the picker keeps the filter as it was.
