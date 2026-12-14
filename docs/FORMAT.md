# The deck format (`deck/0.1`)

A deck is a JSON document. The source of truth for its shape is [`schema/deck.schema.json`](../schema/deck.schema.json) (JSON Schema 2020-12); this page explains it. Example: [`schema/examples/demo.deck.json`](../schema/examples/demo.deck.json).

On disk a deck is either a bare `deck.json` (assets referenced by relative paths) or, from M2, a `.deck` zip containing `deck.json` and an `assets/` folder.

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

### Transition

| Field | Type | Default | Notes |
|---|---|---|---|
| `type` | `none` \| `fade` \| `morph` | | `morph` interpolates objects that share an id with the previous slide (position, size, rotation, opacity, fill, radius); others fade in/out. |
| `duration` | seconds | 0.6 | > 0, ≤ 10. |
| `easing` | Easing | `easeInOutCubic` | |

**Easings:** `linear`, `easeInQuad`, `easeOutQuad`, `easeInOutQuad`, `easeInCubic`, `easeOutCubic`, `easeInOutCubic`, `easeOutBack`.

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
| `bullet` | `none` | `none`, `disc`, `number` (rendered from M3). |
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

```json
{ "id": "title", "type": "text", "x": 120, "y": 280, "w": 860, "h": 240,
  "text": [{ "runs": [{ "text": "Slides as data", "size": 104, "weight": 600, "font": "theme.heading" }] }] }
```

### `image` (rendered from M2)
`src` (required): path inside the deck (`assets/photo.jpg`) or an http(s) URL. `crop`: `{ x, y, w, h }` as fractions 0–1 of the source image; the cropped region is stretched to the box. `radius`: corner radius.

### `video` (M2)
`src` (required), `poster`, `autoplay`, `loop`, `muted` (all booleans default false). Drawn in a DOM layer above the canvas.

### `embed` (M2)
`url` (required, http/https): live web content in an iframe. `fallbackImage`: shown (with a link) if the page refuses to be embedded.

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

`enter` plays when the slide appears, `exit` before it leaves, `emphasis` in between (played from M2/M3).

## Validation

`pnpm validate:examples` checks every `schema/examples/*.deck.json` against the schema (also run in CI). The Rust core additionally checks what a schema can't express: unique ids, theme references that exist, and which fields each object type may use.
