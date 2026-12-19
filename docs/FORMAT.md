# The deck format (`deck/0.1`)

A deck is a JSON document. The source of truth for its shape is [`schema/deck.schema.json`](../schema/deck.schema.json) (JSON Schema 2020-12); this page explains it. Example: [`schema/examples/demo.deck.json`](../schema/examples/demo.deck.json).

On disk a deck is either:

- a **`.deck` package**: a zip with `deck.json` at its root and the media it uses under `assets/` (the normal way to share a deck), or
- a bare **`deck.json`**, with assets as paths relative to it (handy for development and for keeping decks in git).

Asset references (`src`, `poster`, `fallbackImage`) are paths inside the deck (`assets/photo.jpg`) or absolute `http(s)` URLs. Inside a `.deck`, relative paths refer to zip entries; for a bare `deck.json` they resolve against the file's URL. The editor saves a `.deck` as soon as the deck holds asset files, with only the assets the deck still references. Zips are written deterministically (fixed timestamps, `deck.json` first, assets sorted), so the same deck always produces the same bytes. `node scripts/pack-deck.mjs deck.json out.deck` packs one from the command line.

## Conventions

- **Coordinates** are slide units: 1 unit = 1 px at the deck's native `size`. Origin top-left, **y grows downwards**.
- An object's `x, y, w, h` is its **unrotated** box. `rotation` is in degrees, **clockwise**, about the box centre.
- **Colours** are `#rrggbb`, `#rrggbbaa`, or a theme reference such as `theme.accent`. Theme references stay references, so changing the theme recolours the deck.
- **Fonts** are a family name (`"Inter"`) or a theme reference (`"theme.heading"`).
- **Ids** start with a letter and contain letters, digits, `_` or `-` (max 64). Slide ids are unique in the deck. Object ids are unique **within a slide**, group children included. The same object id on two consecutive slides means "the same object": a morph transition animates between them.
- **Defaults are omitted** when the editor saves (shorter files, smaller diffs). Writing a default explicitly is also valid. Whole numbers are written without a decimal point.
- **Strict:** unknown fields are errors, so typos (`"wieght"`) are caught instead of silently ignored.

## Deck

| Field | Type | Notes |
|---|---|---|
| `format` | `"deck/0.1"` | Required. |
| `size` | `{ w, h }` | Integers 1–10000. The slide size in units, e.g. 1600 × 900. |
| `theme` | Theme | See below. |
| `navigation` | `"classic"` \| `"tree"` | Optional. How the presenter moves; see [Tree navigation](#tree-navigation). |
| `slides` | Slide[] | At least one. In presentation order. |

## Theme

| Field | Type | Notes |
|---|---|---|
| `colors` | `{ name: hex }` | `bg` and `fg` are required (defaults for slide backgrounds and text). Values must be hex. Order is preserved. |
| `fonts` | `{ name: family }` | `body` is required (the default text font). |

Removing a theme colour or font that the deck still references is refused.

## Slide

| Field | Type | Default | Notes |
|---|---|---|---|
| `id` | id | | Required. |
| `background` | colour | `theme.bg` | |
| `transition` | Transition | none | How the presenter **arrives at** this slide from the previous one. |
| `objects` | Object[] | | Required. Back-to-front: the first object is drawn at the bottom. |
| `notes` | string | `""` | Speaker notes. |
| `parent` | id | none | Tree navigation: an **earlier** slide this one sits under. See below. |
| `agenda` | boolean | `false` | Tree navigation: the slide the presenter's **A** key returns to. |
| `sound` | Sound | none | `{ "src": "assets/intro.mp3", "loop": true, "volume": 0.6 }`: plays while the slide is shown when presenting. `src` is a deck asset or URL; `volume` 0–1 (default 1). The same `src` on the next slide keeps playing without a restart. |
| `ambient` | Ambient | none | `{ "type": "drift", "color": "theme.accent", "count": 12, "speed": 1 }`: soft shapes drifting behind the objects while presenting (still in the editor and for visitors who prefer reduced motion). `count` 1–40, `speed` > 0 and ≤ 10. |

### Tree navigation

Instead of one long line, a deck can be a map: a cover on top, an agenda under it, topics under the agenda, and detail slides under each topic. Give a slide a `parent` and the presenter switches to tree navigation:

| Key | Goes to |
|---|---|
| ↓ | the slide's first child (into a topic) |
| ↑ | its parent (back out) |
| ← → | the previous / next sibling; past the last one, the previous / next slide in deck order |
| A | the agenda: the slide with `agenda: true`, otherwise the highest slide with two or more children |
| 1–9 | the slide's first, second, … child (at the agenda: straight to a topic) |
| M | the navigation overlay: shown on each move → always shown → hidden |
| Home | the first top-level slide |
| Space, PageDown, click / PageUp, Backspace | next / previous in deck order, so a clicker still walks through everything |

The deck's `navigation` field picks the style explicitly: `"classic"` presents one slide after another and ignores parents (keep the structure, present it like PowerPoint), `"tree"` uses the map. Without it, a deck with parents uses the tree.

Every move flies a camera across the map: all slides sit on it like an org chart (children below their parent, siblings side by side, linked by lines), and the camera pulls back as it travels and settles on the destination, so you can skip topics without hiding slides. A `morph` transition still plays when moving to the very next slide in deck order. Enter animations play on a slide's first visit; coming back (to the agenda, say) shows it fully built.

While presenting, an overlay shows where each arrow leads, labelled with the title of the slide it goes to (← → that carry on in deck order say "previous" / "next"), and a mini-map of the deck with the current slide and those already shown. It appears on arriving at a slide and when the mouse moves, then fades; at the agenda it stays, as one panel with ← ↑ → and the topics numbered for the 1–9 keys. Its cues, topics and map can be clicked. Players embedding the deck can turn it off with the `navigationHud: false` option.

Keep children after their parent in deck order (the editor's **Indent →** does this). A parent that doesn't exist, or comes later, just makes the slide top level, so deleting or moving slides never breaks a deck. Example: [`schema/examples/tree.deck.json`](../schema/examples/tree.deck.json).

### Transition

| Field | Type | Default | Notes |
|---|---|---|---|
| `type` | `none` \| `fade` \| `morph` | | See below. |
| `duration` | seconds | 0.6 | > 0, ≤ 10. |
| `easing` | Easing | `easeInOutCubic` | |

**Easings:** `linear`, `easeInQuad`, `easeOutQuad`, `easeInOutQuad`, `easeInCubic`, `easeOutCubic`, `easeInOutCubic`, `easeOutBack` (overshoots slightly).

**`fade`** cross-fades from the previous slide. **`morph`** matches top-level objects by `id`:

- **On both slides, same type:** `x`, `y`, `w`, `h`, `rotation`, `opacity`, `radius`, `strokeWidth`, `fill` and `stroke` colour (mixed in linear light, so midpoints don't go muddy) and image `crop` are interpolated. Text scales with its box. If the content differs (text, path `d`, image `src`, group children…), the two versions cross-fade at the interpolated position.
- **Same id, different type:** cross-fade, each in its own place.
- **Only on the previous slide:** fades out. **Only on the new slide:** fades in, unless it has an `enter` animation, in which case it waits for that.
- Videos with the same id and source keep playing through the morph.

## Objects

Every object has:

| Field | Type | Default | Notes |
|---|---|---|---|
| `id` | id | | Required. |
| `type` | see below | | Required. |
| `x`, `y` | number | | Required. Top-left of the unrotated box. |
| `w`, `h` | number ≥ 0 | | Required. |
| `rotation` | degrees | 0 | −3600 to 3600, clockwise. Not normalised: morphing 0 → 360 spins a full turn. |
| `opacity` | 0–1 | 1 | |
| `locked` | boolean | false | Editor: can be selected but not moved/resized. |
| `hidden` | boolean | false | Not drawn, not hit-testable. |
| `enter`, `exit`, `emphasis` | Animation | none | See below. |

Fields specific to each type (any other field is an error):

### `rect`
`fill` (colour, omitted = no fill), `stroke` (colour, omitted = no stroke), `strokeWidth` (units, default 1, not scaled with the object), `radius` (corner radius in units, default 0, drawn clamped to half the shorter side).

### `ellipse`
`fill`, `stroke`, `strokeWidth`. The ellipse fills the box.

### `path`
`d` (required): SVG path data in a 0–100 × 0–100 box, stretched to `w × h`. Plus `fill`, `stroke`, `strokeWidth`.

```json
{ "id": "star", "type": "path", "x": 1380, "y": 80, "w": 120, "h": 120, "fill": "theme.sun",
  "d": "M50 0 L61 35 L98 35 L68 57 L79 91 L50 70 L21 91 L32 57 L2 35 L39 35 Z" }
```

### `text`
`text` (required): an array of **paragraphs**, each with **runs** of styled text. `verticalAlign`: `top` (default), `middle`, `bottom`. Text wraps to `w`; `h` is the box used for vertical alignment.

Paragraph:

| Field | Default | Notes |
|---|---|---|
| `runs` | | Required. |
| `align` | `left` | `left`, `center`, `right`, `justify`. |
| `bullet` | `none` | `none`, `disc`, `number`. |
| `level` | 0 | Indent level 0–8. |
| `lineHeight` | 1.2 | Multiple of the font size, 0.5–4. |
| `spaceBefore`, `spaceAfter` | 0 | Units. |

Run:

| Field | Default | Notes |
|---|---|---|
| `text` | | Required. |
| `font` | `theme.body` | |
| `size` | 32 | Units. |
| `weight` | 400 | 100, 200, … 900. |
| `italic`, `underline` | false | |
| `color` | `theme.fg` | |

**Indents and bullets.** One indent step is 1.4 × the paragraph's base size (the size of its first run). A plain paragraph is indented by `level` steps. A bulleted one hangs: the bullet sits at `level` steps and the text starts one step further. Bullets take the first run's font, size and colour. `disc` cycles •, ◦, ▪ by level. `number` counts consecutive numbered paragraphs at the same level ("1.", "2.", …); a shallower paragraph, or an unnumbered one at the same level, restarts the count. An empty paragraph keeps a run with empty text, so a blank line has the height of its style.

```json
{ "id": "title", "type": "text", "x": 120, "y": 280, "w": 860, "h": 240,
  "text": [{ "runs": [{ "text": "Slides as data", "size": 104, "weight": 600, "font": "theme.heading" }] }] }
```

### `image`
`src` (required): path inside the deck (`assets/photo.jpg`) or an http(s) URL. `crop`: `{ x, y, w, h }` as fractions 0–1 of the source image; the cropped region is stretched to the box. `radius`: corner radius.

### `video`
`src` (required), `poster`, `autoplay`, `loop`, `muted` (all booleans default false). Drawn in a DOM layer above the canvas.

### `embed`
`url` (required, http/https): live web content in an iframe. `fallbackImage`: shown (with a link) if the page refuses to be embedded.

### `table`
`rows` (required): cell text, row by row, at most 200 × 30. `header` (default `true`) tints and bolds the first row. `fontSize` (default 28), `textColor` (default `theme.fg`), `fill` (header colour, default a tint of `theme.accent`), `stroke` / `strokeWidth` (grid lines), `radius` (frame corners). Rows and columns are equal; numbers are right-aligned. `source` names the CSV file the rows came from (a deck asset such as `assets/sales.csv`): the rows are always stored in the deck, so it presents and exports offline, and the editor refreshes them from the file when the deck is opened.

### `group`
`children` (required, at least one): objects positioned **relative to the group's top-left corner**. The group's rotation and opacity apply to its children; `w`/`h` is the group's frame. Resizing a group rewrites its children's boxes (there is no hidden scale factor in the file).

## Animations

Animations are data, never code:

| Field | Default | Notes |
|---|---|---|
| `type` | | `fade`, `rise`, `pop`, `draw`, `spin`. |
| `delay` | 0 | Seconds after the slide (and its transition) finishes, 0–60. |
| `duration` | 0.5 | Seconds, > 0, ≤ 60. |
| `easing` | `easeOutCubic` | |

Presenting, moving from slide A to slide B runs:

1. **exit** animations on A (objects that morph into B skip theirs);
2. B's **transition**;
3. **enter** animations on B (after a morph, only for objects new on B).

`delay` counts from the start of its phase, so animations with different delays form a sequence. Pressing next during any of this completes it at once; the next press moves on. Going back shows the previous slide fully built.

| Type | Enter | Exit |
|---|---|---|
| `fade` | opacity 0 → 1 | 1 → 0 |
| `rise` | moves up 60 units into place while fading in | moves up and out while fading |
| `pop` | scales 0.3 → 1 while fading in (try `easeOutBack`) | reverse |
| `spin` | half a turn and scale 0.5 → 1 | reverse |
| `draw` | revealed left to right | hidden right to left |

`emphasis` plays during the enter phase, `delay` seconds after the slide arrives, and returns the object to rest when it ends: `fade` dims briefly, `rise` hops up, `pop` pulses larger, `spin` turns once, `draw` wipes out and back in. Emphasis plays even on objects that arrived by morph.

**Build order** is expressed by `delay` alone (there's no separate order field): animations of a phase start in order of their delays. "One after another" means each delay equals the previous one's delay plus its duration.

## Validation

`pnpm validate:examples` checks every `schema/examples/*.deck.json` against the schema (also run in CI). The Rust core additionally checks what a schema can't express: unique ids, theme references that exist, and which fields each object type may use.
