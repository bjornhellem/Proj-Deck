// Embeddable player: `mountPlayer(element, { src })` or <deck-player src="talk.deck">.
import { Presentation } from "./presentation";
import { loadDeck, loadRuntime } from "./runtime";

export { Presentation, loadDeck, loadRuntime };

export interface PlayerOptions {
  /** URL of a .deck or deck.json, or its bytes. */
  src: string | URL | Uint8Array | ArrayBuffer;
  /** Slide to start at (0-based). */
  start?: number;
  /** Show the prev / next / fullscreen bar (default true). */
  controls?: boolean;
  /** "webgl" (default) or "software" rendering. */
  renderer?: "webgl" | "software";
  /**
   * Where arrow keys etc. are heard: "page" (anywhere on the page) or "focus" (only once the player
   * is clicked or tabbed to). Default: "page" when this is the only player on the page.
   */
  keys?: "page" | "focus";
}

export interface Player {
  presentation: Presentation;
  dispose(): void;
}

const BAR_CSS = `position:absolute;left:0;right:0;bottom:0;display:flex;gap:8px;align-items:center;justify-content:center;
padding:8px;background:linear-gradient(transparent,rgba(0,0,0,.55));opacity:0;transition:opacity .2s;font:500 13px system-ui,sans-serif;color:#fff;z-index:10`;
const BTN_CSS = `all:unset;cursor:pointer;padding:4px 10px;border-radius:6px;background:rgba(255,255,255,.16);color:#fff`;

/** Plays a deck inside `el` (which should have a size). */
export async function mountPlayer(el: HTMLElement, opts: PlayerOptions): Promise<Player> {
  const [{ ck, fonts }, { doc, assets }] = await Promise.all([loadRuntime(), loadDeck(opts.src)]);
  const host = document.createElement("div");
  Object.assign(host.style, { position: "relative", width: "100%", height: "100%" });
  el.appendChild(host);

  let counter: HTMLSpanElement | null = null;
  const pageKeys = opts.keys ? opts.keys === "page" : document.querySelectorAll("deck-player, [data-deck-player]").length <= 1;
  const presentation = new Presentation({
    keyTarget: pageKeys ? window : undefined,
    ck,
    fonts,
    doc,
    assets,
    container: host,
    start: opts.start,
    renderer: opts.renderer,
    onExit: () => document.fullscreenElement && void document.exitFullscreen(),
    onSlideChange: (i) => counter && (counter.textContent = `${i + 1} / ${doc.deck().slides.length}`),
  });

  if (opts.controls !== false) {
    const bar = document.createElement("div");
    bar.className = "deck-player-controls";
    bar.style.cssText = BAR_CSS;
    const btn = (label: string, title: string, fn: () => void) => {
      const b = document.createElement("button");
      b.textContent = label;
      b.title = title;
      b.style.cssText = BTN_CSS;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        fn();
      });
      return b;
    };
    counter = document.createElement("span");
    counter.textContent = `${presentation.index + 1} / ${doc.deck().slides.length}`;
    bar.append(
      btn("‹", "Previous", () => presentation.prev()),
      counter,
      btn("›", "Next", () => presentation.next()),
      btn("⛶", "Fullscreen", () => (document.fullscreenElement ? void document.exitFullscreen() : void presentation.enterFullscreen())),
    );
    host.appendChild(bar);
    host.addEventListener("pointerenter", () => (bar.style.opacity = "1"));
    host.addEventListener("pointerleave", () => (bar.style.opacity = "0"));
    host.addEventListener("focusin", () => (bar.style.opacity = "1"));
  }

  return {
    presentation,
    dispose() {
      presentation.dispose();
      host.remove();
    },
  };
}

/** <deck-player src="talk.deck" start="0" controls="false" renderer="software"></deck-player> */
export class DeckPlayerElement extends HTMLElement {
  static observedAttributes = ["src"];
  player: Player | null = null;
  /** Resolves when the deck is loaded (or rejects). */
  ready: Promise<Player> | null = null;

  connectedCallback() {
    if (!this.style.display) this.style.display = "block";
    if (!this.style.aspectRatio && !this.style.height) this.style.aspectRatio = "16 / 9";
    this.load();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.load();
  }

  disconnectedCallback() {
    this.player?.dispose();
    this.player = null;
  }

  private load() {
    const src = this.getAttribute("src");
    this.player?.dispose();
    this.player = null;
    if (!src) return;
    const ready = mountPlayer(this, { src, start: Number(this.getAttribute("start") ?? 0), controls: this.getAttribute("controls") !== "false",
      renderer: this.getAttribute("renderer") === "software" ? "software" : "webgl",
      keys: this.getAttribute("keys") === "focus" ? "focus" : this.getAttribute("keys") === "page" ? "page" : undefined,
    });
    this.ready = ready;
    ready.then(
      (p) => {
        // A newer src may have replaced this one while it loaded.
        if (this.ready === ready) this.player = p;
        else p.dispose();
      },
      (e) => {
        this.textContent = `Couldn't load deck: ${e instanceof Error ? e.message : e}`;
        this.style.color = "#f88";
      },
    );
  }
}

if (typeof customElements !== "undefined" && !customElements.get("deck-player")) {
  customElements.define("deck-player", DeckPlayerElement);
}

// A self-contained presentation file (exported from the editor as .html): the deck and the
// runtime are inside the page, so it plays offline from a double-click. Boot it.
const embeddedDeck = typeof document !== "undefined" ? document.getElementById("deck-data") : null;
if (embeddedDeck?.textContent) {
  const target = document.getElementById("deck") ?? document.body;
  mountPlayer(target, { src: base64Bytes(embeddedDeck.textContent), keys: "page" }).catch(
    (e) => (target.textContent = `Couldn't open the presentation: ${e instanceof Error ? e.message : e}`),
  );
}

function base64Bytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
