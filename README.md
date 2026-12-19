# proj-deck

An AI-native presentation format and editor. Slides are readable JSON, every edit is a small documented operation, and a Rust/WASM core keeps it all consistent.

- Format: [docs/FORMAT.md](docs/FORMAT.md) · schema: [schema/deck.schema.json](schema/deck.schema.json)
- Operations: [docs/OPERATIONS.md](docs/OPERATIONS.md)
- AI interface (MCP server): [docs/MCP.md](docs/MCP.md)
- Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · status: [PROGRESS.md](PROGRESS.md)

## Run it

Needs Rust (stable) with the `wasm32-unknown-unknown` target, [`wasm-pack`](https://rustwasm.github.io/wasm-pack/), Node 22 and pnpm 10.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-pack          # once
pnpm install
pnpm build:wasm                  # Rust core → packages/core-wasm/pkg
pnpm dev                         # editor at http://localhost:5173
```

The editor opens the demo deck. Other starting points: `?deck=<url>` loads a `.deck` or `deck.json` from a URL, `?stress=200` makes a slide with 200 objects. **Open** loads a `.deck` or `deck.json` (or drop one on the window); **Save** writes it back, as a `.deck` package once the deck contains images or video. **Line** and **Arrow** add strokes you rotate to point anywhere. With objects selected, the panel's **Align** buttons line them up (one object aligns to the slide) and **Distribute** evens out the gaps between three or more. With nothing selected, **Theme (whole deck)** edits the theme's colours and fonts. **Media…** inserts images and videos (or drop them on the canvas), **Web…** embeds a live page, and **Present** (F5) presents from the current slide. The **Animate** tab sets enter, emphasis and exit animations and their order, and **Preview slide** plays the slide's arrival. With **Morphs** on, objects that morph into the next slide get violet outlines, with a dashed ghost and an arrow showing where they go.

| Keys | |
|---|---|
| Click / Shift-click / drag on empty space | select / add to selection / marquee |
| Drag, handles, round handle | move, resize (Shift keeps aspect, Alt from centre), rotate (Shift: 15° steps) |
| Ctrl/Cmd held while dragging | no snapping |
| Arrows (Shift: ×10) | nudge |
| Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z | undo, redo |
| Ctrl/Cmd+C / X / V | copy, cut, paste (on another slide, the first paste keeps ids so objects morph; pasted text becomes a text box, pasted images are inserted) |
| Ctrl/Cmd+D, Ctrl/Cmd+G, Shift+Ctrl/Cmd+G | duplicate, group, ungroup |
| `]` `[` (with Ctrl/Cmd: to front/back) | bring forward, send backward |
| Double-click text, or Enter | edit it in place (Esc or click outside to finish) |
| While editing: Ctrl/Cmd+B / I / U | bold, italic, underline |
| While editing: Ctrl/Cmd+Shift+8 / 7, Tab / Shift+Tab | bullets, numbering, indent / outdent (Enter continues a list) |
| Delete, Esc | delete, deselect / cancel a drag |
| F5 or Ctrl/Cmd+Enter | present (→/Space/click: next, ←: back, Home/End, Esc: exit) |
| Ctrl/Cmd+wheel, wheel | zoom about the pointer, pan |

## New, themes, autosave, export

- **New…** starts a presentation from a layout (Blank, Classic, Topics map) in one of nine ready-made themes (dark ones in deep colours, bright light ones), from a company template in the GitHub templates folder, or from a template file. Templates are ordinary decks: **Save to GitHub → Save as a template** publishes one. The theme panel (nothing selected) can also switch to a ready-made theme at any time.
- **Autosave:** unsaved work is kept in the browser a couple of seconds after each edit. If the browser or computer dies, or the tab is closed without saving, the editor offers to recover it next time.
- **Export HTML** downloads the presentation as one `.html` file (about 10 MB plus media) with the player, engine and fonts inside: double-click it and it plays offline in any browser, with arrow keys and F for fullscreen. Open it in the editor to keep editing. Needs the player built (`pnpm build:player`; `pnpm build` does it first).
- **Sound** (slide panel): a file that plays while the slide is shown, optionally looping; the same file on the next slide keeps playing. **Moving background:** soft shapes drifting behind the slide when presenting.

## Import from PowerPoint, tables with CSV data

- **Open** a `.pptx` to import it as a new deck: slide size and order, theme colours and fonts, backgrounds, text (sizes, colours, bold/italic/underline, alignment, bullets), rectangles, rounded rectangles, ellipses, lines, pictures (with crop), tables, groups and speaker notes. Charts, SmartArt, other shape types and animations are skipped, and the editor says how many of each.
- **Table** inserts a table. Edit the cells as text in the panel, or **Load CSV…** (comma, semicolon or tab separated, as Excel saves them). The numbers are stored in the deck, so it presents and exports offline; the CSV is kept with the deck and, when it's replaced (say a new month's file in the repo), the table updates as the deck opens.
- **Navigation when presenting** (slide panel, nothing selected): Automatic, Classic (one slide after another) or Tree (the map).

## Tree navigation

A deck can be a map instead of a line: cover on top, agenda under it, topics under the agenda, details under each topic. In the editor, **→** under the slide list (or **Under previous →** in the slide panel's **Navigation** section) puts the current slide under the one above it, **←** moves it out a level, and the **Agenda** tick box marks the slide the A key returns to. The slide list draws the tree with lines and shows how many slides sit under each one (↓3). The Navigation section says where the slide sits and shows, as a compass, where each arrow key leads from it when presenting (click one to go there). **Map** (under the slide list) shows the whole deck laid out the way the presenter flies it; the arrow keys move around it exactly as they will when presenting.

When presenting, ↓ goes into a topic, ↑ back out, ← → between topics, **A** to the agenda, **1–9** straight to a topic of the slide you're on, and Home to the cover; the camera flies across the map between slides. Space, PageDown and clicks still walk through everything in order. After every move, an overlay shows where each arrow leads (labelled with the slide's title) and a mini-map with where you are and where you've been, then fades; moving the mouse brings it back. At the agenda it stays, as one panel with ← ↑ → and the numbered topics. Everything in it can be clicked. **M** switches it between shown on each move, always shown, and hidden. Try it with `?sample=tree`. Details: [docs/FORMAT.md](docs/FORMAT.md#tree-navigation).

## Present with notes

**With notes** (next to Present) opens a **speaker view** in a second window: the current slide, what's next (in a tree deck, where each arrow leads), your speaker notes in large type, a timer and the clock. Put the editor window on the projector and press **F** for fullscreen; keep the speaker view on your laptop. Keys work in both windows: arrows and Space to move, **B** / **W** to blank the screen black or white, **T** / **R** to pause or reset the timer, **+** / **−** for the notes size, Esc to end. While presenting, **S** opens the speaker view at any time. Write notes in the slide panel. Spec: [docs/specs/presenter-view.md](docs/specs/presenter-view.md).

## Company server

For a whole company: run `packages/server` and everyone opens one address, signs in with a code sent to their work email (allowed domains only), and opens and saves decks in one company GitHub repository. Nobody needs a GitHub account; each change is a commit with the person's name. Setup: [packages/server/README.md](packages/server/README.md).

## Store presentations on GitHub

**GitHub…** in the toolbar opens the settings: owner, repository, branch, folder, and a fine-grained personal access token limited to that repository with *Contents: read and write* (kept only in this browser; untick "Remember" to keep it for the tab only). **Test connection** checks access. Then:

- **Save to GitHub** commits the deck as `<folder>/<name>/deck.json` with its media in `<name>/assets/`, as plain files Git can diff. Only changed files are uploaded, media the deck no longer uses are removed, and each save is one commit. Once a deck is on GitHub, Ctrl/Cmd+S saves back there (Save As still writes a local file).
- **Open from GitHub** lists the decks in the folder (deck folders, plus bare `.json` and `.deck` files).
- If the deck was changed on GitHub after you opened it, the save is refused instead of overwriting; open it again or save under another name.

## Let an AI edit a deck

```sh
pnpm build:mcp
claude mcp add deck -- node "$PWD/packages/mcp/dist/server.js" "$HOME/talk.deck"
pnpm dev   # then open http://localhost:5173/?deck=http%3A%2F%2F127.0.0.1%3A4310%2Fdeck to watch live
```

Ask Claude for a deck ("Make a three-slide deck introducing our project, with morph transitions"), and watch it appear in the editor. Details, Claude Desktop setup and the tool list: [docs/MCP.md](docs/MCP.md).

## Player

A standalone, presenter-only bundle for web pages:

```sh
pnpm build:player     # packages/player/dist: deck-player.js + assets + demo page + demo.deck
node scripts/serve-static.mjs packages/player/dist 4180   # or any static web server
```

```html
<script type="module" src="deck-player.js"></script>
<deck-player src="talk.deck"></deck-player>
```

Or from script: `import { mountPlayer } from "./deck-player.js"; mountPlayer(element, { src: "talk.deck" })`. Attributes: `start` (slide index), `controls="false"`, `renderer="software"`. `pnpm pack schema/examples/demo.deck.json out/demo.deck` makes a `.deck` from a `deck.json` and its assets.

## Test

```sh
cargo test                # core: ops, inverses, undo/redo, geometry, docs examples
pnpm test                 # Vitest: TS wrapper, schema agreement, zip, text conversion, MCP server
pnpm validate:examples    # example decks against the JSON Schema
pnpm test:e2e             # Playwright (builds player + MCP server first): editing, perf, presenting,
                          # media, .deck files, player, rich text, animation panel, an agent over MCP
```

After changing the schema run `pnpm gen:types`.
