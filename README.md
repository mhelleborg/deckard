# Deckard

A Stream Deck plugin that shows Claude Code sessions on the deck, flags the ones that need you, focuses their
windows, and answers permission prompts and multiple-choice questions from the keys.
UX design: [docs/design.md](docs/design.md).

## Using it

- **Inbox** key: drag **Deckard → Inbox** onto a key in your own profile. It shows how many sessions need you;
  press it to open the Deckard panel (straight into the prompt when only one is open).
- **Deckard panel** (bundled profile, 5x3): top-left key exits (Home) or goes back. Sessions keep their key;
  colour shows state: amber blinking = needs you, green + dot = finished, unseen, blue = working, grey = idle.
  When sessions outnumber keys they are grouped into project folders (worktrees count as their repo).
- **Session key**: press to open its prompt, or its new brief, or (neither) to bring its window to the front and
  mark it seen. Long press (≥ 0.5 s) opens the **session menu**: Brief, Focus, and Answer while a prompt is open.
  - Desktop app sessions open via `claude://code/continue?session=local_…`.
  - Windows Terminal sessions: its window comes to the front and the session's tab is selected. To find the tab,
    Deckard briefly (≈0.2 s) sets the tab's title to a marker and restores it. Tabs whose title is fixed
    (renamed, or `suppressApplicationTitle`) and sessions in a non-focused split pane only get their window focused.
  - Other terminals and editors: the window that owns the Claude Code process is focused (not its tab).
- **Prompt view**: Yes / Always / No for permissions (Always only adds allow rules or directories, never switches
  permission mode); one key per option for questions, with descriptions underneath; multi-select toggles, then Send.
  The session key next to Back focuses the session. The on-screen dialog stays live: whichever answers first wins,
  and a prompt answered on screen disappears from the deck.
- **Brief** (session menu, and at the end of the prompt view's answer row): writes an HTML walkthrough of the session:
  what needs you, the goal, what was done, what is verified, and the plan. A read-only, unsaved fork of the session
  writes it, so the session keeps working. While it is being written the key spins. When it is ready the key pulses
  violet, as do the session key and the Inbox, and a press opens it in your browser. Long press writes a fresh one.
  Briefs are kept in `~/.deckard/briefs` for 14 days.

## How it works

- **Hook** (`hooks/deckard-hook.mjs`, registered in `~/.claude/settings.json`) forwards Claude Code hook events to
  the plugin on `127.0.0.1:47800`. For `PermissionRequest` it holds the request open until the deck answers
  (Claude Code shows its dialog meanwhile). If the plugin is not running it exits at once, so sessions are never
  blocked.
- **Plugin** (`src/`, official `@elgato/streamdeck` SDK v3): session store, view engine (`view.ts`, pure),
  renderer (`render.ts`, SVG), per-device controller (`deck.ts`), HTTP server with a browser simulator
  (`server.ts`, `simulator.ts`), Windows helper for process tree, window focus and Windows Terminal tabs
  (`dev.deckard.sdPlugin/scripts/win-helper.ps1`), desktop app session lookup (`desktop.ts`), brief runner (`brief.ts`).
- State is kept in `~/.deckard/state.json`, so sessions survive a Stream Deck restart. Sessions whose Claude Code
  process has exited are removed.

## API

All POSTs need `X-Deckard: 1` and a JSON body; the Host header must be loopback.

```
POST /event        hook events                       POST /prompt       PermissionRequest (long-poll)
GET  /state        sessions and counts               GET  /deck?device= key images of a panel
POST /deck/press   {device, index, long}             GET  /                 simulator
```

## Develop

```powershell
npm install
npm test           # unit tests (store, view engine, prompt answering)
npm run build      # also regenerates the bundled profile
npm run link       # once: links dev.deckard.sdPlugin into Stream Deck
npm run restart
node scripts/demo.mjs [many]   # demo sessions with open prompts; "clear" removes them
```

Open http://127.0.0.1:47800 for the simulator (the `virtual` device, or mirror a real one).
Set `DECKARD_AUTOSWITCH=1` to switch decks to the Deckard panel when the plugin starts.
