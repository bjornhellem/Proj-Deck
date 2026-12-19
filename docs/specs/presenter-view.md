# Feature spec: Speaker view (presenter notes)

Status: implemented on branch `editor-quick-wins` (December 2026); not yet built or run end to end, see [Verification](#verification).

## Summary

When presenting from the editor, the presenter can open a **speaker view** in a second window: the current slide, what comes next, the slide's speaker notes in large type, a timer, the clock and the slide count. The audience sees only the slides. Keys pressed in either window drive the presentation, so the laptop can sit on the lectern while the projector shows the slides.

## Problem

Notes could already be written for every slide (the `notes` field, edited in the slide panel), but nothing showed them while presenting. Presenters either memorised everything, printed notes, or kept the editor open on a second screen, where it showed the editing UI rather than what matters on stage: what's on screen now, what's next, and how long they've been talking.

## Goals

- Read your notes while presenting, without the audience seeing them.
- Always know what's next. In a tree deck (see [FORMAT.md, Tree navigation](../FORMAT.md#tree-navigation)), that means where each arrow key leads, since there's no single "next".
- Keep time: elapsed time you can pause and reset, plus the clock.
- Control the presentation from the speaker window as well as the audience window.
- Cost nothing when it isn't open: no extra work for audiences or for presenting without notes.

## Non-goals (for now)

- A speaker view in the stand-alone player or in exported `.html` files (see [Later](#later)).
- Rehearsal mode with per-slide timings, or a target duration with warnings.
- Controlling the presentation from a phone.
- Editing notes in the speaker view (edit them in the slide panel).
- Rich-text notes (they're plain text; blank lines separate paragraphs).

## User experience

### Opening it

| How | What happens |
|---|---|
| **With notes** button (next to **Present** in the toolbar) | Opens the speaker window and starts presenting in the editor window. |
| **S** while presenting | Opens the speaker window, or brings it to the front if it's already open. |

Typical two-screen setup: the editor window goes on the projector, the speaker window on the laptop. Browsers let one click do only one of "open a window" and "go fullscreen", so after **With notes** the audience window starts as a full-window view, and **F** makes it fullscreen. **Present** without notes goes fullscreen straight away, as before.

If the browser blocks the window, the editor says so: allow pop-ups for the site, then press **S**.

### Layout

```
┌──────────────────────────────────────────────────────────────────────┐
│ 12:34  [Pause] [Reset]          Slide 4 of 18             14:05      │
├───────────────────────────────────────┬──────────────────────────────┤
│                                       │ NEXT  (tree: WHERE THE       │
│        current slide (large)          │        ARROWS GO)            │
│                                       │ [next slide]  or  ↓ … → …    │
│                                       │                              │
├───────────────────────────────────────┤ NOTES               [A−][A+] │
│ [◀ Back] [Agenda] [Black]   [Next ▶]  │ Notes in large type,         │
│                                       │ scrolling if long.           │
└───────────────────────────────────────┴──────────────────────────────┘
```

- **Current slide:** what the audience sees, rendered fully built.
- **Next:**
  - *Classic decks:* the next slide in order, or "End of the presentation".
  - *Tree decks:* one thumbnail per arrow that leads somewhere (↓ into a topic, → and ← to sibling topics, ↑ back out), each labelled with its arrow, number and first line of text.
- **Notes:** the current slide's `notes`. Blank lines start new paragraphs. The text size (14–72 px, default 28) is adjustable and remembered on that computer. A slide without notes says so, and where to add them.
- **Timer:** starts when the speaker view opens. Pause/Resume and Reset. It turns amber while paused.
- **Header:** slide *n* of *N* and the clock. While the screen is blanked, a badge says "Screen black (any key shows it)".
- **Buttons:**
  - Back, Next, Black;
  - Agenda, in tree decks only.
- On narrow windows the two columns stack.

### Keys

In the **speaker window**:

| Key | Action |
|---|---|
| → Space PageDown Enter N | Next (finishes a running animation first) |
| ← PageUp Backspace P | Previous |
| ↑ ↓ ← → A Home | Tree decks: move around the map, A for the agenda (as in the audience window) |
| B or . / W or , | Blank the audience screen black / white. Any other key brings the slide back. |
| T / R | Pause or resume / reset the timer |
| + / − | Larger / smaller notes |
| Esc | End the presentation (closes both windows) |

In the **audience window**, everything above works as before, plus **S** (speaker view), **F** (fullscreen), **B** and **W** (blank).

### Ending

Esc in either window, or leaving fullscreen in the audience window, ends the presentation and closes the speaker window. Closing the speaker window leaves the presentation running; **S** brings it back.

## Design

### Architecture

- **One engine, two windows.** The speaker window is opened from the editor (same origin, `window.open` with a fixed name), and the editor renders into its document with a second React root. The speaker view therefore shares the deck, fonts, images and CanvasKit with the editor: no second copy of the engine, no messages to keep in sync.
- **Slide pictures** come from the same `Thumbnailer` as the slide list (moved to `thumbnails.ts`). It draws on one CPU surface and copies the pixels into a 2D canvas in the speaker window, using that window's `ImageData`. Previews redraw only when the slide or the deck changes, not on the timer's ticks.
- **State flows one way:**
  - `Presentation` reports slide changes (`onSlideChange`) and blanking (`onBlank`);
  - `Presenter` forwards them to the speaker view's `update()`;
  - the speaker view calls the presentation's public methods: `next`, `prev`, `move`, `setBlank`, `handleKey`.

### Changes

| File | Change |
|---|---|
| `packages/player/src/presentation.ts` | Public `handleKey(e)` (keys from another window), `setBlank()` / `blanked` with B/W keys and an `onBlank` callback; any key while blanked brings the slide back. |
| `packages/editor/src/SpeakerView.tsx` | New: opening the window, mounting/unmounting, the view, its keys, timer and notes size. Styles are inline in the window's document. |
| `packages/editor/src/Presenter.tsx` | Mounts the speaker view (from the button, or S), forwards slide and blank changes, F for fullscreen, closes the view with the presentation. |
| `packages/editor/src/App.tsx` | **With notes** button; the window is opened inside the click handler so the browser allows it. |
| `packages/editor/src/thumbnails.ts` | `Thumbnailer` moved out of `SlideList.tsx`, with a `width` parameter and cross-window `ImageData`. |

No format changes: notes were already part of deck/0.1 (`slide.notes`), edited in the slide panel and readable by the MCP server.

### Performance

- Nothing runs unless the speaker view is open.
- Previews are CPU-rendered once per slide change: the current slide at 640 px, the next one at 360 px, or tree targets at 220 px each, at up to 2× for sharp screens. One reusable surface covers them all.
- The timer re-renders only the header text twice a second; slide pictures are untouched.
- The audience window's rendering is unchanged (WebGL, its own surface).

### Accessibility

- High-contrast dark theme. Notes size goes up to 72 px.
- Everything is reachable by keyboard; buttons carry tooltips with their keys.
- The speaker window has a real `<title>` ("Speaker view"), so it's easy to find among windows.

### Edge cases

| Case | Behaviour |
|---|---|
| Pop-ups blocked | Error notice with what to do; presenting continues without notes. |
| S pressed while the view is open | The same window is brought forward; it's not reopened. |
| Speaker window closed by hand | The view unmounts and frees its renderer; the presentation goes on. |
| Last slide | "End of the presentation" in place of Next. |
| Tree slide with no moves | Same as last slide. |
| Deck navigation forced to classic or tree | The view follows `deck.navigation` exactly as the presenter does. |
| Very long notes | The notes panel scrolls; the layout doesn't. |
| Keys typed in a field | Ignored by the presentation (shared rule in `handleKey`). |

## Verification

What has been checked in a real browser (Chromium via Playwright), with stand-ins for the renderer:

- **Layout:** classic and tree decks: "Next" shows one slide; a tree slide shows "↓ 3. Where we are" and "↑ 1. Project Tide".
- **Keys and controls:** → advances, T pauses the timer (time stays fixed while paused), + enlarges the notes (28 → 30 px), Black blanks the screen and the header shows the badge.
- **Performance:** previews aren't redrawn by timer ticks.

Still to do with the real toolchain (`pnpm install`, `pnpm build:wasm`):

1. `pnpm typecheck && pnpm test`.
2. Manual, two screens:
   - Present → With notes; drag the windows apart, press F on the audience window.
   - Step through a classic deck and the tree example (`?sample=tree`).
   - Check notes, Next, timer, B/W and Esc from both windows.
3. Add an e2e test (`packages/editor/e2e`): click **With notes**, catch the popup with `page.waitForEvent("popup")`, press → in it, and assert the slide count and notes change in the popup and the audience slide advances.

## Acceptance criteria

- [ ] **With notes** opens a speaker window and starts presenting; S opens or focuses it while presenting.
- [ ] The speaker view shows the current slide, next slide(s), notes, timer, clock and slide count, and updates on every slide change from either window.
- [ ] In tree decks, every arrow that leads somewhere is shown with its target.
- [ ] Navigation, B/W blanking and Esc work from the speaker window.
- [ ] Notes size persists between presentations on the same computer.
- [ ] Presenting without notes behaves exactly as before (fullscreen on click, no extra rendering).
- [ ] Blocked pop-ups produce a clear message and don't stop the presentation.

## Later

- **Player and exported HTML:** S opens a speaker view there too. The player has no editor around it, so the view would render its own small previews with the player's CanvasKit, or use a `BroadcastChannel` between two player tabs.
- **Phone remote on the company server:** the server relays Next/Back and shows notes on the presenter's phone, after the same sign-in.
- **Rehearse:** record time per slide, show a target duration and pace.
- **Notes formatting:** bold and lists in notes; notes also in the exported HTML and in a printable handout.
