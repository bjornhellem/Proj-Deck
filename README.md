# proj-deck

An AI-native presentation format and editor. Slides are readable JSON, every edit is a small documented operation, and a Rust/WASM core keeps it all consistent.

- Format: [docs/FORMAT.md](docs/FORMAT.md) · schema: [schema/deck.schema.json](schema/deck.schema.json)
- Operations: [docs/OPERATIONS.md](docs/OPERATIONS.md)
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

The editor opens the demo deck. Other starting points: `?deck=<url>` loads a deck.json from a URL, `?stress=200` makes a slide with 200 objects. **Open** loads any `deck.json` (or drop one on the window); **Save** writes it back.

| Keys | |
|---|---|
| Click / Shift-click / drag on empty space | select / add to selection / marquee |
| Drag, handles, round handle | move, resize (Shift keeps aspect, Alt from centre), rotate (Shift: 15° steps) |
| Ctrl/Cmd held while dragging | no snapping |
| Arrows (Shift: ×10) | nudge |
| Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z | undo, redo |
| Ctrl/Cmd+D, Ctrl/Cmd+G, Shift+Ctrl/Cmd+G | duplicate, group, ungroup |
| `]` `[` (with Ctrl/Cmd: to front/back) | bring forward, send backward |
| Delete, Esc | delete, deselect / cancel a drag |
| Ctrl/Cmd+wheel, wheel | zoom about the pointer, pan |

## Test

```sh
cargo test                # core: ops, inverses, undo/redo, geometry, docs examples
pnpm test                 # Vitest: TS wrapper + Rust output validated against the schema
pnpm validate:examples    # example decks against the JSON Schema
pnpm test:e2e             # Playwright: open → edit → undo → save → reload, perf with 200 objects
```

After changing the schema run `pnpm gen:types`.
