# Deckard UX design

## Entry point: the Inbox key

`Deckard → Inbox` is placed once in the user's own profile. It shows how many sessions need you
(amber, blinking when > 0) and how many finished turns are unseen (green). Pressing it switches the deck to the
Deckard profile: straight into the prompt when exactly one prompt is pending, otherwise to Home.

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

Press: if a prompt is pending, open it; otherwise **focus the session's window** and mark it seen.
Long press (≥ 0.5 s): always focus the window.

### Prompt view

```
[ back ][ session ][ ======= question / tool banner ======= ]
[ opt1 ][  opt2   ][  opt3  ][  opt4  ][ show on screen ]
[ desc1][  desc2  ][  desc3 ][  desc4 ][ send / progress ]     (questions)
[ ============== command / file / detail banner ============ ]  (permissions)
```

- Permission: **Yes** (key 5), **Always** (key 6, labelled with the rule it adds), **No** (key 8, kept apart from
  Yes). Always applies only Claude Code's allow-rule and directory suggestions; mode switches (accept edits, auto)
  are never made from the deck.
- Question: up to 4 options with their descriptions under them. Single-select answers on press and moves to
  the next question; multi-select toggles, then **Send**.
- **Screen** focuses the session window; the prompt stays answerable on the deck and on screen.
- Banners flow text key by key (never splitting a word across the gap between keys); commands use a monospace
  font.
- The screen dialog is shown at the same time; whichever answers first wins. If it is answered on screen, the
  deck view closes by itself.

### Folder view

Back + the project's sessions, same session keys as Home.
