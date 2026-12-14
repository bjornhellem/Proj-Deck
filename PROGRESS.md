# Progress

## Status: M1 complete, awaiting review (branch `m1-core-editor`)

### M1 "done when" check
- **Open demo, rearrange, undo everything, save, reload, same result:** covered by the Playwright test `e2e/editor.spec.ts` ("M1: open demo…"). It opens `schema/examples/demo.deck.json`, moves, resizes, rotates and deletes, undoes back to the exact opened document, redoes, saves (download), reloads the app, opens the saved file, and compares the JSON byte for byte.
- **60 fps dragging with 200 objects:** the perf test (`?stress=200`, select all, 120-frame drag) measures p95 **≈2 ms** to apply the 200 move ops and **≈7.5 ms** to render a frame, on software-emulated WebGL in CI (a real GPU is faster). That's within the 16.7 ms frame budget. The whole drag is one undo step.

### Done
- `crates/deck-core` (Rust): model (serde, strict), semantic validation, all 17 ops + `updateSlide`, exact inverses, atomic batches, undo/redo, transactions with drag coalescing, geometry (rotated bounds, hit-testing, marquee, snapping with guides, rotated resize with anchored corner), WASM bindings. 23 tests, including 20 × 60 random edit sequences undone step by step, and a test that applies every example in `docs/OPERATIONS.md`.
- `packages/core-wasm`: typed TS wrapper (`DeckDocument`, `DeckError`, geometry helpers), TS types generated from the schema (`pnpm gen:types`), Vitest tests incl. Rust output validated against the schema with Ajv.
- `packages/renderer`: CanvasKit renderer for rect, ellipse, path and text (runs, weights, italic, colour, alignment, line height, vertical align), groups with opacity layers, per-object path/paragraph caches. Image/video/embed draw a placeholder until M2.
- `packages/editor`: React editor with slide list (thumbnails, add/duplicate/delete, drag to reorder), canvas, property panel (geometry, colours with theme swatches, stroke, radius, plain text + one style, locked/hidden; slide background, transition, notes), toolbar, keyboard shortcuts, open/save (File System Access API with fallback), zoom/pan, error toasts.
- Docs: `FORMAT.md`, `OPERATIONS.md`, `ARCHITECTURE.md`, `README.md`. CI workflow (`.github/workflows/ci.yml`): fmt, clippy, cargo test, WASM build, generated-types check, schema validation of examples, typecheck, Vitest, Playwright.

### Decisions made during M1 (not covered by the brief, easy to revisit)
- Added an **`updateSlide`** op (background, notes): the op list had no way to change them.
- `duplicateSlide` **keeps object ids** (the copy morphs from the original); new objects created in the editor get ids unused anywhere in the deck, so they never morph by accident.
- Marquee selects objects **fully inside** the rectangle (PowerPoint/Keynote behaviour).
- M1 selects **top-level objects only**; clicking a group child selects the group. Entering groups comes later.
- Resize/rotate handles appear for a **single** selection; a multi-selection can be moved, grouped, deleted and reordered.
- Locked objects can be selected but not moved, resized or rotated.
- Text editing in M1 is plain text in the property panel with one style for the box (taken from its first run); rich editing is M3.
- Positions written by drags are rounded to 0.01 units, rotation to 0.1°, to keep files tidy.
- `rustfmt.toml` sets `max_width = 140`.

### Dependencies added beyond the brief's list (please confirm)
- `@types/react`, `@types/react-dom`, `@types/node`: type definitions only, needed to typecheck the React editor and Node-side tests.
- `@vitejs/plugin-react`: the standard React plugin for Vite.
- (Approved earlier: `ajv`, `json-schema-to-typescript`, bundled Inter/Space Grotesk fonts.)

## Known issues / notes
- `deck_core_bg.wasm` is ~890 KB (~230 KB gzipped) because `wasm-opt` is off (it downloads binaryen) and the build optimises for speed. Can shrink later with `opt-level = "s"` + wasm-opt.
- CanvasKit's WASM is 7.3 MB (3 MB gzipped). The full build includes features we don't use; a custom CanvasKit build could cut it substantially (later).
- The property panel doesn't update live during a drag (by design: React re-renders on commit). It updates on release.
- Chromium logs "GPU stall due to ReadPixels" when thumbnails are drawn under software GL; harmless.
- Path hit-testing uses the rotated box, not the exact shape.

## Next: M2 (media and presenting)
Image objects with crop, video/embed DOM overlay, `.deck` zip import/export, presenter mode with enter animations and morph transitions, `packages/player`.
