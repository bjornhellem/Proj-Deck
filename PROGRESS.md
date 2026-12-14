# Progress

## Status: M3 complete, awaiting review (branch `m3-text-animation`, based on `m2-media-present`)

### M3 scope check
All verified by Playwright tests in `e2e/m3.spec.ts` (12 end-to-end tests pass across M1–M3):
- **Rich text editing:** a ProseMirror overlay while editing, CanvasKit rendering otherwise. Fonts, size, weight, italic, underline, colour, alignment, bullets and numbering, indent levels and line height.
  - The test edits the title in place, styling one word and adding a numbered list with a nested item, then checks the saved runs and paragraphs.
  - The box grows to fit, and a single undo reverts the whole editing session.
  - New text boxes open for typing; formatting with no text selected applies to the whole box.
- **Animation panel:** enter, emphasis and exit effects with delay, duration and easing, plus build-order lists (reorder, Sequence, Together).
  - **Preview slide** plays the previous slide into this one, with the transition and animations, using the real presenter over the canvas.
  - The panel says when an animation will be skipped because the object morphs.
- **Morph preview:** objects that morph into the next slide get violet outlines and an "→ n" tag, plus a dashed ghost of where they land with an arrow. It can be turned off with the **Morphs** toggle, and the inspector notes "Morphs into slide n".

### Done in M3
- **Renderer:**
  - bullets (•/◦/▪ by level, or numbers with restarts) and hanging indents, from shared rules (`renderer/src/paragraph.ts`) used by both the canvas and the editor;
  - empty lines keep their style's height;
  - emphasis animations (transient: fade, rise, pop, spin, draw), composed into the enter phase.
- **Editor, text:**
  - `text/schema.ts`, `convert.ts` (lossless, unit-tested), `session.ts` (in-place editing, live `setText` inside one transaction, auto-grow) and `format.ts` (one formatting API for selection or whole box);
  - shortcuts: Ctrl/Cmd+B/I/U, Ctrl/Cmd+Shift+7/8, Tab/Shift+Tab, Enter continues lists (and ends them on an empty item), Esc.
- **Editor, panels:**
  - Design/Animate tabs, `AnimationPanel.tsx`, `preview.ts`, morph preview in `chrome.ts`;
  - error boundaries so a panel error can't take down the canvas.
- **Presenter fixes found while testing:**
  - it keeps its container's own positioning;
  - a long frame stall (e.g. the GPU compiling shaders on first use) pauses the animation clock instead of skipping the animation;
  - shader warm-up time no longer counts against the first transition.

### Decisions made during M3 (easy to revisit)
- **Each run property is its own ProseMirror mark** (font, size, weight, colour, italic, underline), matching the format one-to-one.
- **Text edits apply to the document live** (inside one transaction), not only on exit. Other views stay current, and undo treats the session as one step.
- **Text boxes grow to fit while typing** but never shrink automatically.
- **Formatting with no text selected** applies to the whole box (PowerPoint-like).
- **Build order is carried by `delay`.** The format has no order field. Moving an item swaps start times with its neighbour; with equal start times, the item that should come second is delayed by 0.1 s.
- **Emphasis plays during the enter phase**, timed from the slide's arrival, including on objects that arrived by morph.
- **Indent step = 1.4 × the paragraph's base size** (its first run's size).

### Dependencies
- **Added in M3:** `prosemirror-model`, `prosemirror-state`, `prosemirror-view`, `prosemirror-commands`, `prosemirror-keymap`, `prosemirror-history` (the core ProseMirror packages; you chose ProseMirror).
- **Still awaiting your confirmation from M1:** `@types/react`, `@types/react-dom`, `@types/node`, `@vitejs/plugin-react`.

## Known issues / notes
- **While editing, text is laid out by the browser, not CanvasKit.** Same fonts, sizes and indents, but line breaks can differ in rare cases (e.g. justified text). They match in all the test cases.
- **Copy/paste into the text editor** keeps our own styles; pasting from other apps brings plain text with bold/italic/underline only.
- **Carried over from M2:**
  - DOM media always draws above canvas content;
  - embed-refusal detection is best-effort;
  - under SwiftShader a black rectangle can appear near playing video (canvas pixels verified correct);
  - full-window presenting runs at ~40 fps here only because this container has no GPU.

## Next: M4 (AI interface)
`packages/mcp`: an MCP server with `get_deck`, `get_slide`, `list_objects`, `apply_ops`, `render_slide_png`; the editor live-reloads when the file changes on disk.
