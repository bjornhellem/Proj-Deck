# Progress

## Branch `editor-quick-wins` (December 2026), on top of M4
Editor: copy/cut/paste, align and distribute, lines and arrows, theme editor with ready-made themes, New dialog with layouts and templates, autosave and recovery, HTML export. Storage: GitHub (settings page, one commit per save, conflict check, templates folder). Format (deck/0.1, additive): slide `parent` and `agenda` (tree navigation), `sound`, `ambient`. Presenter: tree navigation with zoom-and-pan camera flights, sound, moving backgrounds, page-wide arrow keys in the web player. Later on the same branch: speaker view (presenter notes, next slide, timer, B/W blanking; spec in docs/specs/presenter-view.md), deck `navigation` (classic/tree, `setNavigation` op), `table` objects with CSV sources, PowerPoint import, and `packages/server` (email-code sign-in, profiles, GitHub on people's behalf).

**Not yet built or run here** (no package installs in that environment): logic was unit-tested outside the toolchain (tree, camera path, GitHub save/open against a fake API, autosave in a real browser, all generated templates against the JSON Schema, the PowerPoint importer in a real browser on a generated .pptx, the server end to end against fake GitHub and SMTP servers). Before merging: `pnpm install && pnpm gen:types --check` (deck-types.ts was edited by hand), `cargo test`, `pnpm build:wasm && pnpm typecheck && pnpm test && pnpm test:e2e`, and look at flights and moving backgrounds on real hardware.

## Status: M4 complete (all four milestones built), awaiting review. Branch `m4-mcp`, stacked on `m3-text-animation` ← `m2-media-present` ← `m1-core-editor`.

### M4 "done when" check
**"Claude, connected over MCP, can build a three-slide deck with a morph transition from a one-sentence request."**
- **Verified here:** `e2e/m4.spec.ts` starts the real `deck-mcp` server over stdio (as an MCP client does) and plays the conversation an agent would have for "Make a three-slide deck introducing Project Tide, with morph transitions":
  - it reads the guide and the deck, then builds slide 1;
  - it makes a typo, gets a precise error back (`opIndex` 1, unknown id "wavee"), and fixes it;
  - it duplicates and reshapes slides 2 and 3 with morph transitions, and renders all three slides to PNG.
  - Meanwhile the editor, opened on the live URL, follows every change, asks before overwriting an unsaved local edit, and presents the result with the morphs interpolating.
  - `packages/mcp/test/server.test.ts` covers the same flow at protocol level, plus resources, undo and the live endpoint.
- **Not verified here:** an actual Claude model driving the server. I can't attach a new MCP server to my own session, so the "agent" in the test is scripted. Please run the real check: `pnpm build:mcp`, then `claude mcp add deck -- node "$PWD/packages/mcp/dist/server.js" "$HOME/talk.deck"`, then `pnpm dev`, open the live URL (see `docs/MCP.md`), and ask Claude for a deck.

### Done in M4
- **`packages/mcp`:**
  - `DeckSession` creates, opens, applies (atomic save after each batch), undoes, picks up external edits, adds assets, and renders PNGs with CanvasKit in Node (pixel-tested);
  - MCP tools `get_deck`, `get_slide`, `list_objects`, `apply_ops`, `render_slide_png`, plus `undo`, `add_asset`, `get_guide`; docs as resources;
  - server instructions and a guide that teach the morph workflow;
  - a localhost-only HTTP endpoint (`/deck` with ETag and conditional GET, server-sent `/events`, CORS for localhost origins only);
  - a Node bundle via `vite build --ssr`.
- **Editor live reload:**
  - server-sent events from deck-mcp; `If-None-Match` polling for any other URL; modification-time polling for files opened with the file picker;
  - keeps the current slide, selection and zoom;
  - ignores bytes it already has (including its own saves);
  - with unsaved local changes it shows a banner (load the new version / keep mine) instead of overwriting.
- **Docs:** `docs/MCP.md` (setup for Claude Code and Claude Desktop, live view, tools), README section, architecture.

### Decisions made during M4 (easy to revisit)
- **One deck file per server process**, given as the argument and created if missing (blank 1600×900 deck with the demo theme).
- **Every successful `apply_ops` saves immediately.** `undo` undoes one batch and saves.
- **Slides can be referenced by id or 1-based number** in tool arguments.
- **Extra tools beyond the brief:** `undo`, `add_asset`, `get_guide` (small, and they make agents noticeably more effective).
- **The live view is served by the MCP server itself** (default port 4310), bound to 127.0.0.1 and readable only from localhost pages.
- **Reloading from disk restarts the editor's undo history** from the new version; there is no merging (last writer wins, with a prompt when you have unsaved edits).

### Dependencies
- **Added in M4:** `@modelcontextprotocol/sdk` 1.32.2 (the official MCP SDK; also a root dev dependency for the e2e test) and `zod` 4.6.7 (the SDK uses it for tool input schemas).
- **Earlier ones still awaiting your confirmation:** `@types/react`, `@types/react-dom`, `@types/node`, `@vitejs/plugin-react` (M1); ProseMirror was confirmed for M3.

### Test totals
28 Rust tests, 26 Vitest tests, 13 Playwright end-to-end tests (one or more per milestone), schema validation of the examples, typecheck, rustfmt and clippy. All are in the CI workflow, which hasn't run on GitHub yet because no pull request has been opened.

## Known issues / notes
- **`deck-mcp` must run from the repo checkout** (it loads the core WASM, CanvasKit and fonts from sibling packages). Publishing it as a standalone npm package would mean copying those files into its `dist/`.
- **The PNG renderer can't show live media:** videos appear as their poster, embeds as their fallback image (or a placeholder).
- **Carried over:**
  - DOM media draws above canvas content;
  - embed-refusal detection is best-effort;
  - editing text uses the browser's layout while the box is open;
  - presenter smoothness measured here only under software GL (~40 fps full-window; 60 fps at a quarter of the pixels). Please check on real hardware.

## Out of scope (per the brief), possible next steps
Real-time collaboration (ops are serialisable and absolute, ready for a CRDT layer), PowerPoint import/export, PDF/video export, comments, Electron packaging, mobile layouts. Smaller follow-ups noted along the way:
- exact path hit-testing;
- canvas layers so media can sit between shapes;
- smaller WASM builds;
- a true stroke-tracing "draw" animation;
- merging live reloads instead of replacing.
