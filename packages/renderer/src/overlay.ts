// DOM layer for <video> and <iframe> objects, positioned over the canvas.
//
// The layer uses the same view transform as the canvas (slide units → CSS px:
// scale, then offset), applied as one CSS transform on a container; each
// element gets its own transform inside it built from the same box/rotation
// maths as the canvas renderer. Both are updated in the same animation frame,
// so they can't drift apart.
import type { SlideObject } from "@deck/core-wasm";
import type { Fx } from "./animation";
import type { Assets } from "./assets";

export interface OverlayView {
  scale: number;
  ox: number;
  oy: number;
}

export interface OverlayOptions {
  assets: Assets;
  /** Presenting: videos may autoplay, have controls, iframes take input. Editing: everything is inert. */
  live: boolean;
  /** How long an embed may take to load before showing its fallback (ms). */
  embedTimeout?: number;
}

interface Item {
  key: string;
  el: HTMLElement;
  kind: "video" | "embed";
  seen: boolean;
}

/** Media objects found in a list of objects, with the CSS transform of their ancestors. */
interface Placed {
  o: Extract<SlideObject, { type: "video" | "embed" }>;
  parent: string;
  alpha: number;
}

/** CSS transform placing an (x, y, w, h, rotation) box: move to its centre, rotate, move back. */
function boxTransform(o: { x: number; y: number; w: number; h: number; rotation?: number }, fx?: Fx): string {
  const cx = o.x + o.w / 2 + (fx?.dx ?? 0);
  const cy = o.y + o.h / 2 + (fx?.dy ?? 0);
  const rot = (o.rotation ?? 0) + (fx?.rotate ?? 0);
  const s = fx && fx.scale !== 1 ? ` scale(${fx.scale})` : "";
  return `translate(${cx}px, ${cy}px) rotate(${rot}deg)${s} translate(${-o.w / 2}px, ${-o.h / 2}px)`;
}

function collect(objects: SlideObject[], fx: Map<string, Fx> | undefined, out: Placed[], parent = "", alpha = 1, top = true) {
  for (const o of objects) {
    if (o.hidden) continue;
    const f = top ? fx?.get(o.id) : undefined;
    const a = alpha * (o.opacity ?? 1) * (f?.alpha ?? 1);
    if (o.type === "video" || o.type === "embed") {
      out.push({ o, parent: parent + (f ? boxTransform(o, f) : boxTransform(o)), alpha: a });
    } else if (o.type === "group") {
      // Children are relative to the group's top-left, inside its rotation.
      collect(o.children, undefined, out, parent + boxTransform(o, f) + " ", a, false);
    }
  }
}

/** Result of checking whether a page can be shown in a frame. */
export type EmbedCheck = "allowed" | "refused" | "unreachable" | "unknown";

/**
 * Best-effort check whether `url` can be framed. Browsers don't tell the
 * embedding page when a frame is blocked (the iframe still fires "load" with
 * an error page inside), so:
 * 1. A no-cors request fails only on network errors → "unreachable".
 * 2. A CORS request, when the server allows it, exposes X-Frame-Options and
 *    CSP frame-ancestors → "refused" or "allowed".
 * Otherwise "unknown": the caller relies on a load timeout.
 */
export async function checkEmbeddable(url: string, signal?: AbortSignal): Promise<EmbedCheck> {
  try {
    await fetch(url, { mode: "no-cors", credentials: "omit", signal });
  } catch {
    return signal?.aborted ? "unknown" : "unreachable";
  }
  try {
    const r = await fetch(url, { mode: "cors", credentials: "omit", signal });
    const xfo = r.headers.get("x-frame-options")?.toLowerCase();
    if (xfo && (xfo.includes("deny") || xfo.includes("sameorigin"))) return "refused";
    const csp = r.headers.get("content-security-policy")?.toLowerCase() ?? "";
    const fa = /frame-ancestors\s+([^;]+)/.exec(csp)?.[1].trim();
    if (fa && fa !== "*" && !fa.split(/\s+/).includes("*")) return "refused";
    return r.ok ? "allowed" : "unknown";
  } catch {
    return "unknown"; // CORS not allowed: can't tell
  }
}

export class DomOverlay {
  readonly root: HTMLDivElement;
  private layer: HTMLDivElement;
  private items = new Map<string, Item>();

  constructor(
    container: HTMLElement,
    private opts: OverlayOptions,
  ) {
    this.root = document.createElement("div");
    this.root.className = "deck-overlay";
    Object.assign(this.root.style, { position: "absolute", inset: "0", overflow: "hidden", pointerEvents: "none" });
    this.layer = document.createElement("div");
    Object.assign(this.layer.style, { position: "absolute", left: "0", top: "0", transformOrigin: "0 0" });
    this.root.appendChild(this.layer);
    container.appendChild(this.root);
  }

  /**
   * Shows the media objects of `objects` at view `v`. Elements are reused by
   * key (prefix + object id + source), so a video that stays on screen across
   * slides — e.g. during a morph — keeps playing.
   */
  update(objects: SlideObject[], v: OverlayView, fx?: Map<string, Fx>): void {
    this.layer.style.transform = `translate(${v.ox}px, ${v.oy}px) scale(${v.scale})`;
    this.items.forEach((i) => (i.seen = false));
    const placed: Placed[] = [];
    collect(objects, fx, placed);
    let z = 0;
    for (const { o, parent, alpha } of placed) {
      const id = o.id.replace(/~from$/, "");
      const key = o.type === "video" ? `v:${id}:${o.src}` : `e:${id}:${o.url}`;
      let item = this.items.get(key);
      if (!item) {
        item = { key, kind: o.type, seen: true, el: o.type === "video" ? this.makeVideo(o) : this.makeEmbed(o) };
        this.items.set(key, item);
        this.layer.appendChild(item.el);
      }
      item.seen = true;
      const s = item.el.style;
      s.width = `${o.w}px`;
      s.height = `${o.h}px`;
      s.transform = parent;
      s.opacity = String(alpha);
      s.zIndex = String(z++);
      s.visibility = alpha <= 0.001 ? "hidden" : "visible";
    }
    for (const [k, i] of this.items) {
      if (!i.seen) {
        if (i.el instanceof HTMLVideoElement) i.el.pause();
        i.el.remove();
        this.items.delete(k);
      }
    }
  }

  /** Elements currently shown, by object id (for tests and the presenter). */
  element(id: string): HTMLElement | null {
    for (const i of this.items.values()) if (i.el.dataset.objectId === id) return i.el;
    return null;
  }

  clear(): void {
    this.items.forEach((i) => i.el.remove());
    this.items.clear();
  }

  dispose(): void {
    this.clear();
    this.root.remove();
  }

  private base(el: HTMLElement, id: string) {
    el.dataset.objectId = id;
    Object.assign(el.style, { position: "absolute", left: "0", top: "0", transformOrigin: "0 0", pointerEvents: this.opts.live ? "auto" : "none" });
  }

  private makeVideo(o: Extract<SlideObject, { type: "video" }>): HTMLVideoElement {
    const v = document.createElement("video");
    this.base(v, o.id);
    v.style.objectFit = "cover";
    v.style.background = "#000";
    v.playsInline = true;
    v.muted = !!o.muted;
    v.loop = !!o.loop;
    v.preload = "auto";
    const poster = o.poster ? this.opts.assets.url(o.poster) : null;
    if (poster) v.poster = poster;
    const src = this.opts.assets.url(o.src);
    if (src) v.src = src;
    if (this.opts.live) {
      // Without autoplay, show controls so the presenter can start it.
      v.controls = !o.autoplay;
      if (o.autoplay) {
        v.autoplay = true;
        v.play().catch(() => {
          // Browsers block unmuted autoplay without a user gesture: fall back to muted.
          v.muted = true;
          void v.play().catch(() => (v.controls = true));
        });
      }
    }
    return v;
  }

  private makeEmbed(o: Extract<SlideObject, { type: "embed" }>): HTMLElement {
    const box = document.createElement("div");
    this.base(box, o.id);
    box.className = "deck-embed";
    box.style.background = "#fff";

    const fallback = document.createElement("a");
    fallback.className = "deck-embed-fallback";
    fallback.href = o.url;
    fallback.target = "_blank";
    fallback.rel = "noopener noreferrer";
    Object.assign(fallback.style, {
      position: "absolute", inset: "0", display: "none", alignItems: "flex-end", justifyContent: "flex-start",
      background: "#1d2228 center / cover no-repeat", color: "#fff", textDecoration: "none", font: "600 24px Inter, system-ui, sans-serif",
    });
    const fb = o.fallbackImage ? this.opts.assets.url(o.fallbackImage) : null;
    if (fb) fallback.style.backgroundImage = `url("${fb}")`;
    const label = document.createElement("span");
    label.textContent = `Open ${hostOf(o.url)} ↗`;
    Object.assign(label.style, { margin: "16px", padding: "8px 14px", background: "rgba(0,0,0,.65)", borderRadius: "8px" });
    fallback.appendChild(label);

    const frame = document.createElement("iframe");
    Object.assign(frame.style, { position: "absolute", inset: "0", width: "100%", height: "100%", border: "0" });
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups allow-presentation");
    frame.setAttribute("allow", "fullscreen; autoplay; encrypted-media");
    frame.referrerPolicy = "no-referrer";
    frame.loading = "eager";
    frame.title = o.url;

    const showFallback = (reason: string) => {
      if (box.dataset.state === "fallback") return;
      box.dataset.state = "fallback";
      box.dataset.reason = reason;
      frame.remove();
      fallback.style.display = "flex";
    };
    let loaded = false;
    frame.addEventListener("load", () => {
      loaded = true;
      if (box.dataset.state !== "fallback") box.dataset.state = "loaded";
    });
    // Refused pages often still fire "load", so check the headers too.
    void checkEmbeddable(o.url).then((c) => (c === "refused" || c === "unreachable") && showFallback(c));
    setTimeout(() => !loaded && showFallback("timeout"), this.opts.embedTimeout ?? 10_000);
    frame.src = o.url;

    box.append(frame, fallback);
    return box;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
