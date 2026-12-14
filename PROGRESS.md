# Progress

## Done
- `docs/ARCHITECTURE.md` and `schema/deck.schema.json` (draft 2020-12) — awaiting review.
- `schema/examples/demo.deck.json`: 3 slides (rect, ellipse, path, text) with morphs between them; validates against the schema.

## Next (M1, after review)
- Monorepo scaffold (pnpm + Cargo workspaces), `deck-core` model + ops + undo/redo + tests, WASM wrapper, CanvasKit renderer, editor.

## Decisions
See "Decisions made" in `docs/ARCHITECTURE.md`.

## Known issues / environment
- `wasm-pack` and the `wasm32-unknown-unknown` Rust target are not installed in this environment yet; they'll be installed at the start of M1.
