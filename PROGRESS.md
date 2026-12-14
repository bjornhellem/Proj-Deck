# Progress

## Status: M2 complete, awaiting review (branch `m2-media-present`, based on `m1-core-editor`)

### M2 "done when" check
All verified by Playwright tests in `e2e/m2.spec.ts`:
- **The demo presents with smooth morphs between at least three slides.** The demo now has 5 slides, each arriving by morph. The test presents it and checks mid-transition frames: the orb flies and changes colour, the card rotates, the star spins, the photo fades in, and on the last slide the photo grows to full-bleed while its crop is interpolated (Ken Burns).
- **Video plays.** On slide 4 the video autoplays (muted, looping) and its time advances. It also plays in the standalone player.
- **The player works from a static web server.** `pnpm build:player` output is served by a plain Node static server (`scripts/serve-static.mjs`). The test loads the page, navigates by click and keys, and checks the video plays from the `.deck`'s own assets.
- Also tested:
  - embeds that refuse framing (X-Frame-Options, CSP `frame-ancestors`) or can't be reached show the fallback image and a link, and a framable page loads live;
  - inserting an image, cropping it, saving as `.deck`, reloading and reopening gives the same JSON and the same asset files.

### Smoothness, measured honestly
- Our own work per presenter frame is small: p95 ≈ 8 ms, and 1.5–2.6 ms median per morph frame.
- In this CI container the browser has no GPU (SwiftShader software rendering). At 1400×820 frames arrive every ~25 ms (~40 fps), limited by software rasterisation of a full-window canvas.
- At a quarter of the pixels (700×410) every transition runs at 60 fps. A blank WebGL page in the same setup runs at 60 fps, and our JS work stays far below a frame.
- I expect 60 fps on a laptop with a GPU, but **I couldn't verify that here**. Please try `pnpm dev` → Present on real hardware.
- Two fixes came out of profiling:
  - text in morphs now scales instead of being re-laid out each frame (3.9 → 0.1 ms per frame);
  - the presenter warms up GPU shaders before the first transition.

### Done in M2
- **Core (Rust):** `morph.rs` (match by id, interpolate geometry, colour in linear light, radius, stroke width, crop; cross-fade on content changes) and `easing.rs`, both exposed to TS.
- **`.deck` packages:** dependency-free zip reader/writer (platform `CompressionStream`), with CRC checks, path-traversal protection and deterministic output. It interoperates with `zip`/`unzip` (tested).
- **Renderer:**
  - `Assets` and `ImageStore`, for images with crop and corner radius;
  - posters and fallback images in thumbnails;
  - enter/exit animation effects (fade, rise, pop, spin, draw);
  - `DomOverlay` for video and iframes, kept in the same frame and transform as the canvas, with embed refusal detection.
- **Player (`packages/player`):** `Presentation` handles exit → transition → enter phases, fullscreen, keys and click, and letterboxing. The embeddable bundle offers `<deck-player>` and `mountPlayer()`, and comes with a demo page.
- **Editor:**
  - insert images and videos (button or drag & drop; posters are generated automatically) and web embeds;
  - media inspector: crop, fit to image, replace, video flags, embed URL and fallback;
  - selection chrome on a layer above the media;
  - `.deck` open/save (switching from `deck.json` to `.deck` once the deck holds assets);
  - Present mode (F5), sharing the player's `Presentation`.
- **Demo:** two media slides with generated assets in `schema/examples/assets/` (an abstract JPEG, a 4 s VP9 WebM and its poster). The core tests now use a stable 3-slide fixture, `schema/examples/basic.deck.json`.

### Decisions made during M2 (easy to revisit)
- **Morph matches top-level objects only.** Groups morph as a unit.
- **New objects that have an `enter` animation** wait for it instead of fading in during a morph. **Objects that morph** skip their exit and enter animations.
- **Pressing next mid-animation** completes the animation; the next press advances. Going back shows the slide fully built.
- **The `draw` animation is a left-to-right reveal** for now; a true stroke-tracing effect can come later.
- **Text in a morph scales with its box** (Keynote-style) rather than re-wrapping.
- **Embeds are sandboxed** (`allow-scripts allow-same-origin allow-forms allow-popups allow-presentation`) and inert in the editor. They're live in the presenter, where clicking them doesn't advance the slide.
- **Videos without `autoplay`** show controls in the presenter. Unmuted autoplay that the browser blocks falls back to muted.
- **Asset names** come from the file name, made unique (`assets/aurora-2.jpg`). Unreferenced assets are dropped on save.
- **The demo now starts from `demo.deck`** (assets bundled in memory). `?deck=<url>` accepts a `.deck` or a `deck.json`.

### Dependencies
None added in M2. The zip support uses web-platform APIs, and `scripts/pack-deck.mjs` imports the TS source directly through Node's built-in type stripping (Node ≥ 22.18). Still awaiting your confirmation from M1: `@types/react`, `@types/react-dom`, `@types/node`, `@vitejs/plugin-react`.

## Known issues / notes
- **DOM media always sits above canvas content**, regardless of z-order (a shape placed "in front of" a video shows behind it). Fixing it means splitting the canvas into layers around each media element; worth doing if decks need it.
- **Embed refusal detection is best-effort.** Browsers don't expose blocked frames. We catch unreachable hosts, and X-Frame-Options/CSP when the server allows CORS; otherwise a page that refuses framing shows the browser's error page until the 10 s timeout. A desktop (Electron) build can check headers reliably.
- **Under SwiftShader**, Chromium sometimes composites a black rectangle near a playing `<video>` above a WebGL canvas. The canvas pixels themselves are correct (verified by reading them back), so this is a compositor issue in software GL. If it shows up on real hardware, the player accepts `renderer="software"`.
- **WASM sizes are unchanged from M1.** The core WASM is ~900 KB (~240 KB gzipped) and CanvasKit 7.3 MB (3 MB gzipped).
- **A bare `deck.json` opened from disk can't reach its asset folder** (browsers don't grant directory access from a file picker). The editor warns, shows placeholders, and saves it back as `deck.json`. Opening the deck via `?deck=<url>` or as a `.deck` works.

## Next: M3 (text and animation editing)
Rich text editing (ProseMirror or Lexical, your choice), animation panel with preview, morph preview in the editor.
