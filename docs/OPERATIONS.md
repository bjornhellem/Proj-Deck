# Operations

Operations ("ops") are the **only** way to change a deck. Each op is a JSON object with an `"op"` field. The Rust core (`crates/deck-core/src/ops.rs`) implements them; the editor, and later the MCP server, only ever send ops.

## How ops behave

- **Batches are atomic.** `apply([op, op, …])` applies the ops in order. If one fails, the ones before it are rolled back and the document is unchanged.
- **One batch = one undo step.** Every op computes its exact inverse when applied; undo replays the inverses in reverse order, redo replays the ops.
- **Transactions** (`begin` … `commit`) merge several batches into one undo step. Inside a transaction, repeated `moveObject` / `resizeObject` / `rotateObject` on the same object coalesce, so a long drag is a single small undo step. `cancel` reverts the open transaction.
- **Absolute values.** Ops set values ("x = 10"), they don't add deltas. Replaying an op is deterministic, which keeps the door open for CRDT-based collaboration later.
- **Normalised ops.** The change set returned by `apply` contains each op with its optional fields filled in (generated ids, default indices), so it can be logged and replayed exactly.
- **Addressing.** Slides are addressed by `id`. Objects by `slide` + `id`; objects inside groups are found by id too (ids are unique within a slide).

## Results and errors

Success returns a change set:

```json
{ "rev": 7, "slides": ["s1"], "structure": false, "theme": false,
  "ops": [{ "op": "moveObject", "slide": "s1", "id": "orb", "x": 10, "y": 20 }] }
```

`slides` lists slides whose content changed; `structure` is true when slides were added, removed or reordered; `theme` when the theme changed.

Failure returns a structured error and changes nothing:

```json
{ "code": "invalidValue", "message": "opacity must be between 0 and 1, got 2", "opIndex": 1, "path": "object.opacity" }
```

| `code` | Meaning |
|---|---|
| `parse` | Not valid JSON, unknown op, missing or unknown field. |
| `notFound` | A slide or object id doesn't exist. |
| `duplicateId` | An id is already in use. |
| `invalidValue` | A value is out of range or malformed (bad colour, missing theme colour, field not allowed on this object type…). |
| `invalidOp` | Not possible in the current state (deleting the only slide, emptying a group). |

## Slide ops

### addSlide
Inserts a slide at `index` (default: at the end).
```json
{ "op": "addSlide", "index": 1, "slide": { "id": "s9", "objects": [] } }
```
Inverse: `deleteSlide`.

### deleteSlide
```json
{ "op": "deleteSlide", "id": "s9" }
```
Fails with `invalidOp` on the only slide. Inverse: `addSlide` with the slide and its index.

### moveSlide
Moves a slide so it ends up at `index`.
```json
{ "op": "moveSlide", "id": "s3", "index": 0 }
```

### duplicateSlide
Copies a slide. **Object ids are kept**, so the copy morphs from the original. `newId` defaults to `<id>-copy` (then `-copy2`, …); `index` defaults to right after the original.
```json
{ "op": "duplicateSlide", "id": "s1", "newId": "s1b" }
```

### updateSlide
Partial update of `background`, `notes`, and the tree-navigation fields `parent` and `agenda` (see FORMAT.md). `null` resets a field to its default.
```json
{ "op": "updateSlide", "id": "s1", "props": { "background": "theme.accent", "notes": "Pause here." } }
```

### setTransition
Sets, or with `null` removes, how the presenter arrives at this slide.
```json
{ "op": "setTransition", "slide": "s2", "transition": { "type": "morph", "duration": 0.9, "easing": "easeInOutCubic" } }
```

## Object ops

### addObject
Inserts an object at `index` in the slide (or in group `parent`); default is on top.
```json
{ "op": "addObject", "slide": "s1", "index": 0,
  "object": { "id": "badge", "type": "rect", "x": 40, "y": 40, "w": 200, "h": 60, "radius": 30, "fill": "theme.accent" } }
```
The object (and its children) must be valid and its ids unused on the slide.

### deleteObject
```json
{ "op": "deleteObject", "slide": "s1", "id": "badge" }
```
Refuses to remove the last child of a group (ungroup or delete the group instead).

### updateObject
Partial update of any fields except `id` and `type`. `null` resets a field to its default (or removes it: `"fill": null` means no fill).
```json
{ "op": "updateObject", "slide": "s1", "id": "orb", "props": { "fill": "#00c2a8", "opacity": 0.8, "stroke": null } }
```

### moveObject
Sets the box's top-left (unrotated) position.
```json
{ "op": "moveObject", "slide": "s1", "id": "orb", "x": 900, "y": 120 }
```

### resizeObject
Sets the size, and optionally the position (resizing from a left/top handle moves the box too). Resizing a group scales its children.
```json
{ "op": "resizeObject", "slide": "s1", "id": "orb", "x": 900, "y": 120, "w": 500, "h": 500 }
```

### rotateObject
Degrees, clockwise, about the box centre (−3600 to 3600).
```json
{ "op": "rotateObject", "slide": "s1", "id": "star", "rotation": 72 }
```

### reorderObject
Moves an object within its parent so it ends up at `index` (0 = back).
```json
{ "op": "reorderObject", "slide": "s1", "id": "title", "index": 0 }
```

### groupObjects
Wraps two or more objects that share a parent into a new group. The group's box is the union of the members' rotated bounds; members keep their look and z-order; the group takes the topmost member's place. `groupId` defaults to `group`, `group2`, …
```json
{ "op": "groupObjects", "slide": "s1", "ids": ["card", "title"], "groupId": "hero" }
```

### ungroupObjects
Replaces a group by its children in the group's place, baking the group's position, rotation and opacity into them so nothing moves on screen.
```json
{ "op": "ungroupObjects", "slide": "s1", "id": "hero" }
```

### setText
Replaces a text object's paragraphs.
```json
{ "op": "setText", "slide": "s1", "id": "title",
  "text": [{ "align": "center", "runs": [{ "text": "Hello ", "weight": 700 }, { "text": "world", "color": "theme.accent" }] }] }
```

### setAnimation
Sets, or with `null` removes, an object's `enter`, `exit` or `emphasis` animation.
```json
{ "op": "setAnimation", "slide": "s1", "id": "orb", "slot": "enter", "animation": { "type": "pop", "delay": 0.2, "duration": 0.6 } }
```

## Deck ops

### setTheme
Replaces the theme. Refused if the deck references a colour or font the new theme doesn't define.
```json
{ "op": "setTheme", "theme": { "colors": { "bg": "#ffffff", "fg": "#111111", "accent": "#ff2e7e", "muted": "#888888", "sun": "#ffc23d" },
                               "fonts": { "heading": "Space Grotesk", "body": "Inter" } } }
```

### setNavigation
How the presenter moves: `"classic"` (one slide after another, as in PowerPoint) or `"tree"` (a map of topics built from slides' `parent`). `null` goes back to the default: tree when any slide has a parent.
```json
{ "op": "setNavigation", "navigation": "classic" }
```

## Using ops from TypeScript

```ts
import { initCore, DeckDocument } from "@deck/core-wasm";

await initCore();
const doc = DeckDocument.load(json);
doc.apply([
  { op: "duplicateSlide", id: "s1", newId: "s2" },
  { op: "setTransition", slide: "s2", transition: { type: "morph" } },
  { op: "moveObject", slide: "s2", id: "orb", x: 100, y: 100 },
]);          // throws DeckError on failure; tryApply() returns { ok, value | error }
doc.undo();  // reverts the whole batch
const saved = doc.toJson();
```

## Geometry helpers (read-only)

The core also answers geometry questions so every client agrees: `hitTest(slide, x, y, tolerance)`, `marquee(slide, x0, y0, x1, y1)`, `bounds(slide, ids)`, `snap(slide, exclude, box, threshold, maskX, maskY)` (returns a correction and guide lines), and `resizeBox(box, rotation, hx, hy, px, py, options)`.
