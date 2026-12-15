# Architecture

## One-paragraph summary

The **document lives in Rust** (`deck-core`, compiled to WASM). It is the single source of truth and the only thing that changes it is an **operation** (a JSON object). The React editor, the player and the MCP server are all thin clients: they send ops to the core, get back a change set, and re-render. Rendering is done in TypeScript with **CanvasKit** for everything vector/text/image, plus a **DOM overlay** for `<video>`/`<iframe>` that uses the same view matrix as the canvas.

```
             ┌──────────── packages/editor (React) ───────────┐
 pointer ──► │ tools (select/drag/resize/rotate) → ops JSON    │
             └──────────────┬──────────────────────▲───────────┘
                            │ apply(ops)           │ ChangeSet {rev, dirty ids}
             ┌──────────────▼──────────────────────┴───────────┐
             │ packages/core-wasm  (typed TS wrapper)          │
             │   crates/deck-core: model · ops+inverses · undo │
             │   hit-test · bounds · snapping · morph          │
             └──────────────┬──────────────────────────────────┘
                            │ read slide/object snapshots (JSON)
             ┌──────────────▼──────────────────────────────────┐
             │ packages/renderer: CanvasKit scene + DOM overlay │
             └─────────────────────────────────────────────────┘
   packages/player = core-wasm + renderer + Presentation (no editor UI);
                     the editor's Present mode uses the same Presentation
   packages/mcp    = core-wasm + renderer in Node (CanvasKit renders PNGs) behind an
                     MCP stdio server, plus a localhost HTTP/SSE feed for live view
```

## Core (`crates/deck-core`)

- **Model:** plain serde structs mirroring `schema/deck.schema.json`. Theme references (`theme.accent`) are kept as written and resolved at render time, so changing the theme recolours everything.
- **Validation on load:** schema rules + what JSON Schema can't express: unique slide ids, object ids unique within a slide (groups included), theme references exist.
- **Operations:** a Rust enum, serde-tagged by `op` (e.g. `{"op":"moveObject","slide":"s1","id":"orb","x":10,"y":20}`). Objects are addressed by `(slide, id)`. Ops carry **absolute values** (set x to 10, not "move by 10") so they are idempotent and easy to make CRDT-friendly later.
- **Apply:** `apply(batch) -> Result<ChangeSet, OpError>`. Each op is validated, applied, and its **inverse op** computed from the state just before it. A batch is atomic: if op *k* fails, inverses of ops *0..k-1* are applied and a structured error `{code, message, opIndex, path}` is returned. The document is never left half-modified.
- **Undo/redo:** a stack of entries, each `{ops, inverses}`. Undo applies the inverses in reverse; redo re-applies the ops. A new edit clears redo.
- **Transactions for gestures:** `begin()` … many `apply()` … `commit()` produces *one* undo entry. During a drag the editor sends an absolute `moveObject` per frame; the transaction coalesces ops on the same target, keeping the first inverse and the last forward op, so a 2-second drag is one small undo step.
- **Geometry:** object box `(x, y, w, h)` is the unrotated rectangle, rotated by `rotation` degrees clockwise about its centre. The core computes world corners, axis-aligned bounds, hit tests (exact for rect/ellipse, rotated box for others in M1), resize with anchored opposite corner in rotated space, and snapping (slide edges/centre, other objects' edges/centres) returning both the snapped value and the guide lines to draw.
- **Morph:** `morph_frame(from, to, p)` matches top-level objects by id and returns the objects to draw at progress `p`, with geometry, colours (mixed in linear light), radius, stroke width and image crop interpolated, and cross-fades where content differs. Easing curves live in Rust too; the renderer's TS copy is checked against them in a test.

## WASM boundary

Ops, change sets and snapshots cross as **JSON strings** (serde_json on the Rust side, `JSON.parse` on the TS side). That's simple and debuggable and fast enough for our sizes (a 200-object slide is ~40 KB). Hot paths avoid it: per-frame calls (`hitTest(x, y)`, `snap(...)`) take and return numbers / small typed arrays. `ChangeSet` lists dirty slide and object ids so the renderer re-reads only what changed.

## Renderer (`packages/renderer`)

- Keeps a cache per object (SkPath, Paragraph, Image) keyed by object revision; a frame is "for each visible object: save, concat transform, draw cached thing, restore". At 200 objects that is well within budget; we redraw the whole slide each frame rather than tracking damage rectangles.
- **View transform:** one 2D matrix (slide units → CSS px, × devicePixelRatio for the canvas). The DOM overlay applies the same matrix as a CSS `transform` on a container, and each `<video>`/`<iframe>` gets its own `translate/rotate` inside it, so the two layers cannot drift.
- Editor chrome (selection boxes, handles, snap guides, marquee) is drawn by the renderer in a second pass on the same canvas, in screen space.
- Fonts: loaded as font files into a CanvasKit `TypefaceFontProvider`; theme font names map to families. The repo bundles the variable versions of Inter (upright + italic) and Space Grotesk (SIL OFL); weights drive the `wght` axis. Unknown families fall back to Inter.

## Media, assets and presenting

- **Assets:** `Assets` (renderer) holds asset bytes in memory (from a `.deck`, or inserted in the editor) and resolves other paths against the deck's URL. `.deck` zips are read and written in TS without dependencies, using the platform's `CompressionStream("deflate-raw")`.
- **Images** are decoded once into CanvasKit images with mipmaps (`ImageStore`) and drawn with crop and corner radius by CanvasKit.
- **Video and embeds** live in `DomOverlay`: one container carries the view transform as CSS, and each element gets the same centre-rotate transform the canvas uses. The canvas and the overlay update in the same animation frame. Elements are keyed by id + source, so a video persists across a morph. Embeds are sandboxed iframes. Browsers don't tell the embedding page when a frame is refused, so the overlay checks reachability (a `no-cors` request), reads `X-Frame-Options` / CSP `frame-ancestors` when CORS allows, and falls back after a timeout. A fallback shows the `fallbackImage` and a link to open the page.
- **Editor layers:** CanvasKit slide → DOM media → Canvas2D chrome (selection, handles, guides, morph preview, outside-slide dimming) → the text editor while editing. Handles stay above videos. The chrome canvas takes pointer input; in the editor, media elements are inert.
- **Animation preview** in the editor runs the real `Presentation` in a box over the canvas: the previous slide, built, then into the current one.
- **Stalls:** if more than 100 ms passes between animation frames (say, the GPU compiling shaders), the presenter pauses its clock instead of skipping ahead.
- **Presentation** (`packages/player`): letterboxed canvas + overlay, keyboard/click navigation, a small phase machine (exit → transition → enter), and fullscreen. Before presenting it draws each slide and morph midpoint once off-screen so Skia compiles its GPU shaders up front, and during morphs text keeps its layout and scales (no re-layout per frame).
- **Player bundle:** `pnpm build:player` produces `packages/player/dist/deck-player.js` plus assets, all loaded relative to the script, so the folder can be copied to any static host. `<deck-player src="talk.deck">` or `mountPlayer(el, { src })`.

## Editor (`packages/editor`)

React owns the chrome (slide list, property panel, toolbar). The canvas is **not** React-rendered: a single `<canvas>` driven by a `requestAnimationFrame` loop, with pointer events going to a small tool state machine (idle → pressing → dragging/resizing/rotating/marquee). React subscribes to the core's revision number and re-renders panels only on commit, not on every drag frame. Open/save uses the File System Access API where available, with `<input type=file>` / download as fallback.

## Text editing

The canvas renders text with CanvasKit. While a text box is being edited, a **ProseMirror** view replaces it in place:
- **Positioning:** the view is placed with the same transform as the canvas (view scale and offset, then the object's centre rotation). Inside it 1 CSS px = 1 slide unit, so sizes, line heights and indents carry over unchanged, and the bundled fonts are registered as DOM `FontFace`s too.
- **Schema:** it mirrors the format. Paragraphs carry `align`, `bullet`, `level`, `lineHeight` and spacing; each run property (font, size, weight, italic, underline, colour) is its own mark. Conversion both ways is lossless (unit-tested).
- **Shared layout:** bullet labels and hanging indents come from the renderer's shared rules (`paragraph.ts`), applied as decorations, so editing and rendering agree.
- **Undo:** each edit is written back as a `setText` op inside a transaction opened when editing starts. Canvas, thumbnails and other views stay live, and the whole session is one undo step. Inside the session, ProseMirror's own history handles Ctrl/Cmd+Z.
- **Formatting:** the inspector acts on the selection while editing, and on the whole box otherwise (`text/format.ts`).

## AI interface (`packages/mcp`)

`DeckSession` holds one deck file:
- it applies op batches through the same core, saving after each (atomic write: temp file + rename);
- it re-reads the file when someone else changed it;
- it renders slides to PNG with the same `SlideRenderer` on a CPU CanvasKit surface.

`server.ts` exposes the session as MCP tools over stdio (the official TypeScript SDK) and runs a localhost-only HTTP endpoint (`/deck`, server-sent `/events`). The editor uses that endpoint to follow changes live. The bundle (`vite build --ssr`) inlines our workspace packages and keeps the SDK, zod and CanvasKit as dependencies. See [MCP.md](MCP.md).

## Files and versioning

- Canonical serialisation: 2-space-indented JSON, keys in a fixed order (id, type, geometry, style, content, animations), whole numbers without `.0`, **default values omitted** (shorter files, smaller diffs, fewer tokens for the AI). Reading accepts defaults written explicitly.
- `format: "deck/0.1"` is checked on load; future versions get a migration function in the core.
- TS types are generated from the schema; the Rust structs are hand-written and a test round-trips every example file through Rust and validates the output against the schema, so the two can't diverge silently.

## Decisions made (see also PROGRESS.md)

1. **Object ids are unique per slide, not per deck** — required for morph (same id on two slides = same object).
2. **A slide's `transition` describes arriving at that slide** (PowerPoint convention): morph is set on the destination slide.
3. **Group children use coordinates relative to the group's top-left.** Resizing a group rewrites its children's boxes (no hidden scale factor in the file). Group rotation/opacity apply to children.
4. **Rotation is not normalised**, so morphing 0 → 360 spins a full turn, which is what an author typing 360 means.
5. **Path hit-testing uses the rotated box**; exact path hit-testing later.
6. Omitted `fill`/`stroke` means none; text defaults to `theme.fg`, `theme.body`, 32 units.
7. **`duplicateSlide` keeps object ids**, so a duplicated slide morphs from its original. The editor gives *new* objects ids unused anywhere in the deck, so they never morph by accident.
8. **An extra op, `updateSlide`** (background, notes), because the op list had no way to change those.
9. **Morphs match top-level objects only.** A group morphs as a unit.
10. **DOM media always draws above canvas content**, whatever the z-order says (a known limit of the overlay approach; see PROGRESS.md).
