# Deckard UX design

## Entry point: the Inbox key

`Deckard → Inbox` is placed once in the user's own profile. It shows how many sessions need you
(amber, blinking when > 0) and how many finished turns are unseen (green). With nothing waiting, it pulses violet
when a brief is ready. Pressing it switches the deck to the Deckard profile: straight into the prompt when exactly one
prompt is pending, otherwise to Home. With no prompts and exactly one new brief, it opens the brief instead.

## The Deckard profile (5x3)

Every key is the same plugin action; the plugin draws a *view* across all of them.
Key 0 (top left) is always navigation: **Exit** on Home (back to the previous profile), **Back** elsewhere.

### Home

Sessions in **stable order** (first seen), so a session keeps its key while its colour changes. Moving keys
under your finger is the worst thing a physical deck can do, so urgency is shown by colour and blinking, never
by reordering.

When there are more sessions than keys, sessions are **grouped by project** (worktrees count as their repo).
A project with one session still shows that session directly; projects with several show a folder key with a
count and a dot per session. If even that overflows, the last key pages.

### Session key

- top: project (small) · middle: desktop session title, first prompt, or folder name · bottom: status
- amber blinking + white dot: needs you (prompt or question) · green + dot: finished, unseen
- blue with moving dots: working · grey: idle
- violet bar along the bottom, status line flashing "brief ready": a new brief is waiting

Press: if a prompt is pending, open it; if a new brief is ready, open the brief; otherwise **focus the session's
window** and mark it seen. Long press (≥ 0.5 s): the **session menu**.

### Session menu

```
[ back  ][ session ][ ===== title · status ===== ]
[ brief ][  focus  ][ answer ]
[ ======== message / what you asked / folder ======== ]
```

The session key (next to back) shows its window too. **Answer** appears only while a prompt is open.

### Briefs

A brief is an HTML walkthrough of a session: *needs you* (decisions, questions, risks) first, then the goal in
your words with any deviations, what was done (grouped by purpose, with diffs to expand), what is and is not
verified, and the plan. It is written by a **fork** of the session (`claude -p --resume <id> --fork-session
--no-session-persistence`). The fork knows everything the session knows, its reasoning included, while the session
itself is untouched and keeps working. The fork is read-only (Read, Grep, Glob, git diff/status/log/show), skips MCP
servers and the Deckard hook, and is not saved. The plugin saves its reply to `~/.deckard/briefs` with a CSP that
blocks network access, and opens it in the default browser. Briefs older than 14 days are deleted.

Brief key states: **Brief** (none yet: press to write) · **writing** with a spinner and elapsed time (typically
under a minute) · **Brief ready**, pulsing violet until opened · **Open brief** (read, still current) · **Update brief**
(read, but the session has moved on: press writes a new one) · **Brief failed** (press to retry; a previous brief is
kept if there was one). A long press on the Brief key always writes a new brief.

Each brief costs one model call over the session's whole context, so a press reopens the current brief instead of
writing again whenever it can.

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
