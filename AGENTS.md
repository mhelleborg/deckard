# AGENTS.md

Guidance for coding agents working in this repository. For what Deckard does and how people use it, see
[README.md](README.md); for the deck's UX (views, keys, states), see [docs/design.md](docs/design.md).

Deckard is a Stream Deck plugin (Elgato SDK v3, TypeScript, Node 24 in the Stream Deck runtime) plus a Claude Code
hook. The hook forwards Claude Code events to the plugin over loopback HTTP; the plugin keeps a session store and
draws views across the deck's keys as SVG images. Windows is the primary platform (process tree, window and
Windows Terminal tab focus go through a PowerShell helper).

## Map

```
hooks/deckard-hook.mjs          Claude Code hook: forwards events; long-polls PermissionRequest for the deck's answer
hooks/claude-settings.example.json   which hook events to register (users merge this into ~/.claude/settings.json)
hooks/deckard-statusline.mjs    Claude Code status line: passes plan usage (rate limits) and session cost to the plugin
src/plugin.ts                   entry point: wiring, persistence (~/.deckard/state.json), pruning, transcript watching
src/sessions.ts                 SessionStore: sessions, prompts (permission/question), status, attention
src/view.ts                     pure view engine: Nav + sessions -> Cell[] (KeyModel + Press) per key
src/render.ts                   KeyModel -> SVG data URL (144x144); inbox key; the neon theme (outline, strip, label)
src/logo.ts                     the Deckard eye and wordmark as SVG (keys, README, icons)
src/deck.ts                     DeckController (one per device: nav, presses, answering) and DeckManager (render loop, inbox, long press)
src/server.ts, src/simulator.ts HTTP API on 127.0.0.1:47800 and the browser simulator
src/brief.ts, src/brief-page.ts session briefs: fork runner, cleanup; schema + HTML template
src/diff.ts                     Diff key: git working-tree diff as a page
src/catalog.ts                  known project folders; launching new sessions
src/transcript.ts               incremental transcript reading (context use, compactions, cache hit)
src/desktop.ts                  Claude desktop app session records (claude:// deep links, titles)
src/winhelper.ts                client for dev.deckard.sdPlugin/scripts/win-helper.ps1 (Win32 via PowerShell)
dev.deckard.sdPlugin/           the plugin folder Stream Deck loads: manifest, images, bundled profile, scripts, bin/ (built)
dev.deckard.sdPlugin/scripts/brief-guard.mjs   PreToolUse hook that keeps brief forks read-only
scripts/make-profile.mjs        generates the bundled Deckard profile (run by `npm run build`)
scripts/make-logo.mjs           regenerates docs/logo.svg, plugin icons and marketplace PNGs (`npm run logo`)
scripts/demo.mjs                loads demo sessions and open prompts into a running plugin
tests/*.test.ts                 node:test suites; tests/loader.mjs maps .js imports to .ts
```

## Commands

```powershell
npm install
npm test             # all unit tests (needs Node >= 22.7 for --experimental-transform-types)
npm run typecheck
npm run build        # regenerates the profile, bundles to dev.deckard.sdPlugin/bin/plugin.js
npm run restart      # restart the plugin in Stream Deck (after build)
npm run link         # once per machine; needs developer mode: npx streamdeck dev
node scripts/demo.mjs [many|clear]
```

Plugin logs: `%APPDATA%\Elgato\StreamDeck\Plugins\dev.deckard.sdPlugin\logs\` (newest file).
State: `~/.deckard/state.json`, briefs in `~/.deckard/briefs`, project config in `~/.deckard/projects.json`.

## Checking a change

1. `npm test` and `npm run typecheck`.
2. `npm run build && npm run restart`. Note that a restart kills any brief fork that is running.
3. Look at it: open http://127.0.0.1:47800 (the simulator; device `virtual` is a 5x3 panel that always exists), or
   drive it over HTTP and read the images back:
   ```bash
   curl -s -X POST -H 'content-type: application/json' -H 'x-deckard: 1' \
     http://127.0.0.1:47800/deck/press -d '{"device":"virtual","index":1,"long":true}'
   curl -s 'http://127.0.0.1:47800/deck?device=virtual'   # nav + key images (SVG data URLs)
   curl -s http://127.0.0.1:47800/state                    # sessions and counts
   ```
   `node scripts/demo.mjs` gives you sessions with open prompts to look at.
4. The physical deck can only be checked by the user; say when you have not seen it.

When behaviour a user sees changes, update [docs/design.md](docs/design.md) (UX) and [README.md](README.md).

## Rules that are easy to break

- **The hook must never get in a session's way.** `hooks/deckard-hook.mjs` is registered globally and runs in
  every Claude Code session on the machine, straight from this checkout, so edits take effect at once. It must
  always exit 0, stay fast (short timeouts), and do nothing when the plugin is not running. `PermissionRequest`
  long-polls for at most 590 s, inside the 600 s hook timeout. `DECKARD_HOOK=off` makes it a no-op (brief forks set it).
- **The deck never escalates permissions.** "Always" applies only `addRules` and `addDirectories` suggestions, never
  `setMode`. Keep it that way.
- **Loopback API security.** POSTs need `X-Deckard: 1` and a JSON content type (no CORS is ever granted), and the Host
  header must be `127.0.0.1:47800` or `localhost:47800` (DNS rebinding). The Windows helper only opens `claude://` URLs
  and files inside the briefs and diff folders. Don't widen these.
- **Brief forks must keep the session's prompt cache.** The fork's first request has to start with the same bytes as
  the session's: do not add `--tools`, `--strict-mcp-config`, `--disallowedTools` or `--json-schema` to `briefArgs`
  (each was measured as a full cache miss); keep `--model` set to the session's model. Read-only is enforced by
  `brief-guard.mjs` (a PreToolUse deny also beats the user's allow rules), not by removing tools. Tests assert this.
- **Brief pages never contain model-written markup.** All model text goes through `escapeHtml`/`inline` in
  `brief-page.ts`; the page carries a no-network CSP. Tests check class names and the CSP.
- **Keys don't move under a finger.** Sessions keep first-seen order; urgency is colour and blinking, never reordering.
  Key 0 is always navigation (Exit on Home, Back elsewhere). Presses act on key up so long presses (>= 350 ms) work.
- **`view.ts` stays pure** (no I/O, time passed in), so views are testable without a deck.
- **Key images use plain SVG.** No filters, masks or clip paths (Stream Deck's renderer may not draw them); fake glow
  with a wider, faint stroke, as `outline()` in `render.ts` and `eye()` in `logo.ts` do.
- **Don't hand-edit `dev.deckard.sdPlugin/profiles/Deckard.streamDeckProfile`**; change `scripts/make-profile.mjs`.
- **Spawning `claude` from inside a Claude Code session** (tests, experiments): unset `CLAUDECODE`,
  `CLAUDE_CODE_ENTRYPOINT` and `CLAUDE_CODE_CHILD_SESSION`, and set `DECKARD_HOOK=off`, or the child counts as a
  child session and shows up on the deck.

## Working style

- TypeScript, tabs, ES modules with `.js` import specifiers. Files mix CRLF and LF line endings: keep a file's
  existing endings when editing it.
- Several agents often work in this checkout at the same time. Run `git status` before committing and commit only
  the files you changed; don't revert or reformat other people's in-progress work.
- Commit messages: an imperative summary line, then a body that says what changed and why.
