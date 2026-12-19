// Tree navigation overlay for the presenter: where each arrow key leads (labelled with the
// slide it goes to), a mini-map of the deck with the current slide and the ones already shown,
// and at the agenda a strip of its topics (number keys or a click fly straight there).
//
// In "auto" mode it appears on arriving at a slide and when the mouse moves, then fades; at
// the agenda it stays. M cycles auto → always → off. Plain DOM, so the standalone player has it too.
import type { Slide } from "@deck/core-wasm";
import { exits, slideTitle, type SlideTree } from "./tree";

export type HudMode = "auto" | "always" | "off";

export interface HudState {
  tree: SlideTree;
  slides: Slide[];
  index: number;
  visited: Set<number>;
  size: { w: number; h: number };
}

const SHOW_MS = 3200;
const POKE_MS = 2200;
const MAP_W = 190;
const MAP_H = 66;
const SVG = "http://www.w3.org/2000/svg";

const CSS = `
.deck-nav { position: absolute; inset: 0; z-index: 5; pointer-events: none; opacity: 0; transition: opacity .3s ease;
  font: 500 12px/1.25 Inter, system-ui, -apple-system, sans-serif; color: #fff; }
.deck-nav.on { opacity: 1; }
.deck-nav.on .deck-nav-hit { pointer-events: auto; }
.deck-nav button { font: inherit; color: inherit; cursor: pointer; }
.deck-nav-glass { background: rgba(20,24,32,.5); border: 1px solid rgba(255,255,255,.14); backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%); box-shadow: 0 4px 16px rgba(0,0,0,.3), inset 0 1px 0 rgba(255,255,255,.08); }
.deck-nav:not(.on) .deck-nav-glass { backdrop-filter: none; -webkit-backdrop-filter: none; }
.deck-nav-cue { position: absolute; display: flex; align-items: center; gap: 6px; max-width: 26%; padding: 3px 10px 3px 4px;
  border-radius: 999px; white-space: nowrap; transition: background .15s; }
.deck-nav-cue:hover { background: rgba(40,52,70,.75); }
.deck-nav-cue .k { display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 50%; background: rgba(255,255,255,.16); font-size: 11px; flex: none; }
.deck-nav-cue .t { overflow: hidden; text-overflow: ellipsis; }
.deck-nav-cue .s { color: rgba(255,255,255,.5); font-size: 11px; font-weight: 400; }
.deck-nav-cue.up { top: 10px; left: 50%; transform: translateX(-50%); }
.deck-nav-cue.down { bottom: 10px; left: 50%; transform: translateX(-50%); }
.deck-nav-cue.left { left: 10px; top: 50%; transform: translateY(-50%); }
.deck-nav-cue.right { right: 10px; top: 50%; transform: translateY(-50%); flex-direction: row-reverse; padding: 3px 4px 3px 10px; }
.deck-nav-map { position: absolute; right: 10px; bottom: 10px; padding: 5px; border-radius: 8px; }
.deck-nav-map svg { display: block; overflow: visible; }
.deck-nav-map rect { cursor: pointer; }
.deck-nav-agenda { position: absolute; left: max(10px, calc(50% - 380px)); right: max(10px, calc(50% - 380px)); bottom: 10px;
  display: flex; flex-direction: column; align-items: center; gap: 5px; }
.deck-nav-agenda .top { display: flex; align-items: center; justify-content: center; gap: 6px; max-width: 100%; }
.deck-nav-agenda .deck-nav-cue { position: static; transform: none; max-width: 200px; min-width: 0; }
.deck-nav.agenda .deck-nav-map { top: 10px; bottom: auto; }
.deck-nav-topics { min-width: 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: center; padding: 4px; border-radius: 10px; }
.deck-nav-topics button { display: flex; align-items: center; gap: 5px; padding: 3px 8px 3px 3px; border-radius: 7px; max-width: 200px;
  border: 1px solid rgba(255,255,255,.12); background: rgba(255,255,255,.06); white-space: nowrap; }
.deck-nav-topics button:hover { background: rgba(255,255,255,.16); }
.deck-nav-topics button .n { display: inline-grid; place-items: center; min-width: 17px; height: 17px; border-radius: 5px; background: var(--deck-nav-accent, #3d8bff); font-size: 10.5px; font-weight: 700; }
.deck-nav-topics button.seen .n { background: rgba(255,255,255,.22); }
.deck-nav-topics button .t { overflow: hidden; text-overflow: ellipsis; }
.deck-nav-topics .lbl { color: rgba(255,255,255,.55); font-size: 10.5px; padding: 0 4px; }
.deck-nav-toast { position: absolute; top: 10px; right: 10px; padding: 4px 10px; border-radius: 7px; background: rgba(20,24,32,.7);
  font: 500 12px Inter, system-ui, sans-serif; color: #fff; opacity: 0; transition: opacity .3s; pointer-events: none; z-index: 6; }
.deck-nav-toast.on { opacity: 1; }
`;

export class NavHud {
  mode: HudMode = "auto";
  private el: HTMLDivElement;
  private toast: HTMLDivElement;
  private style: HTMLStyleElement;
  private timer = 0;
  private toastTimer = 0;
  private state: HudState | null = null;
  /** Stays up without fading (the agenda, or a hub with topics). */
  private pinned = false;

  constructor(
    private container: HTMLElement,
    private go: (index: number) => void,
  ) {
    const doc = container.ownerDocument;
    this.style = doc.createElement("style");
    this.style.textContent = CSS;
    this.el = doc.createElement("div");
    this.el.className = "deck-nav";
    this.el.dataset.testid = "nav-hud";
    this.toast = doc.createElement("div");
    this.toast.className = "deck-nav-toast";
    container.append(this.style, this.el, this.toast);
  }

  /** Arrived at a slide: rebuild for it and show (unless the mode is off). */
  arrive(state: HudState): void {
    this.state = state;
    if (!state.tree.active) return this.setOn(false);
    this.build();
    this.pinned = state.index === state.tree.agenda && state.tree.children[state.index].length > 0;
    this.show(SHOW_MS);
  }

  /** Leaving a slide (the camera is flying): the cues would point the wrong way. */
  hide(): void {
    clearTimeout(this.timer);
    this.setOn(false);
  }

  /** The mouse moved: bring it back for a moment. */
  poke(): void {
    if (this.state?.tree.active) this.show(POKE_MS);
  }

  /** M: auto → always → off. */
  cycle(): HudMode {
    this.mode = this.mode === "auto" ? "always" : this.mode === "always" ? "off" : "auto";
    const doc = this.container.ownerDocument;
    this.toast.textContent = `Navigation: ${this.mode === "auto" ? "shown on each move" : this.mode === "always" ? "always shown" : "hidden"} (M)`;
    this.toast.classList.add("on");
    clearTimeout(this.toastTimer);
    this.toastTimer = (doc.defaultView ?? window).setTimeout(() => this.toast.classList.remove("on"), 1600);
    if (this.mode === "off") this.hide();
    else if (this.state?.tree.active) this.show(SHOW_MS);
    return this.mode;
  }

  get visible(): boolean {
    return this.el.classList.contains("on");
  }

  dispose(): void {
    clearTimeout(this.timer);
    clearTimeout(this.toastTimer);
    this.el.remove();
    this.toast.remove();
    this.style.remove();
  }

  private show(ms: number) {
    clearTimeout(this.timer);
    if (this.mode === "off") return this.setOn(false);
    this.setOn(true);
    if (this.mode === "always" || this.pinned) return;
    this.timer = (this.container.ownerDocument.defaultView ?? window).setTimeout(() => this.setOn(false), ms);
  }

  private setOn(on: boolean) {
    this.el.classList.toggle("on", on);
  }

  private build() {
    const s = this.state!;
    const doc = this.container.ownerDocument;
    const { tree, slides, index } = s;
    const e = exits(tree, index);
    this.el.replaceChildren();
    this.el.classList.toggle("agenda", tree.children[index].length > 0 && index === tree.agenda);
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
      const n = doc.createElement(tag);
      n.className = cls;
      if (text !== undefined) n.textContent = text;
      return n;
    };

    const kids = tree.children[index];
    const topics = kids.length > 0 && index === tree.agenda;
    const cue = (dir: "up" | "down" | "left" | "right", to: number | null, arrow: string, inOrder = false, parent: HTMLElement = this.el, cls = "deck-nav-cue deck-nav-glass deck-nav-hit") => {
      if (to === null) return;
      const b = el("button", `${cls} ${dir}`);
      b.dataset.testid = `nav-${dir}`;
      b.title = `${arrow} ${slideTitle(slides, to, 80)}`;
      b.append(el("span", "k", arrow));
      const t = el("span", "t", slideTitle(slides, to, 24));
      b.append(t);
      // Left/Right with no sibling that way step through the deck in order instead.
      if (inOrder) t.append(el("span", "s", dir === "right" ? "  · next" : "  · prev"));
      b.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.go(to);
      });
      parent.append(b);
    };

    if (!topics) {
      cue("up", e.up, "↑");
      cue("down", e.down, "↓");
      cue("left", e.left, "←", e.leftInOrder);
      cue("right", e.right, "→", e.rightInOrder);
    } else {
      // The agenda view: every way out in one panel at the bottom, clear of the slide's content:
      // up on top, left and right at the sides, the topics (down) in the middle, numbered.
      const panel = el("div", "deck-nav-agenda deck-nav-hit");
      panel.dataset.testid = "nav-agenda";
      const top = el("div", "top");
      cue("left", e.left, "←", e.leftInOrder, top, "deck-nav-cue deck-nav-glass");
      cue("up", e.up, "↑", false, top, "deck-nav-cue deck-nav-glass");
      cue("right", e.right, "→", e.rightInOrder, top, "deck-nav-cue deck-nav-glass");
      const box = el("div", "deck-nav-topics deck-nav-glass");
      box.dataset.testid = "nav-topics";
      box.append(el("span", "lbl", kids.length > 1 ? `↓ 1–${Math.min(9, kids.length)}` : "↓"));
      kids.forEach((k, n) => {
        const b = el("button", s.visited.has(k) ? "seen" : "");
        b.title = slideTitle(slides, k, 80);
        b.append(el("span", "n", n < 9 ? String(n + 1) : "·"), el("span", "t", slideTitle(slides, k, 22)));
        b.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.go(k);
        });
        box.append(b);
      });
      panel.append(top, box);
      this.el.append(panel);
    }

    this.el.append(this.map());
  }

  /** The whole deck as a small org chart: you are here, you've been there. */
  private map(): HTMLElement {
    const s = this.state!;
    const { tree, size, index } = s;
    const doc = this.container.ownerDocument;
    const box = doc.createElement("div");
    box.className = "deck-nav-map deck-nav-glass deck-nav-hit";
    box.dataset.testid = "nav-map";
    const maxX = Math.max(...tree.pos.map((p) => p.x)) + size.w;
    const maxY = Math.max(...tree.pos.map((p) => p.y)) + size.h;
    const k = Math.min(MAP_W / maxX, MAP_H / maxY);
    const w = size.w * k;
    const h = size.h * k;
    const svg = doc.createElementNS(SVG, "svg");
    svg.setAttribute("width", String(Math.ceil(maxX * k)));
    svg.setAttribute("height", String(Math.ceil(maxY * k)));
    const node = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) => {
      const n = doc.createElementNS(SVG, tag);
      for (const [a, v] of Object.entries(attrs)) n.setAttribute(a, String(v));
      svg.append(n);
      return n;
    };
    tree.parent.forEach((p, i) => {
      if (p < 0) return;
      const a = tree.pos[p];
      const z = tree.pos[i];
      const x0 = (a.x + size.w / 2) * k;
      const y0 = a.y * k + h;
      const x1 = (z.x + size.w / 2) * k;
      const y1 = z.y * k;
      const my = (y0 + y1) / 2;
      node("path", { d: `M${x0},${y0} C${x0},${my} ${x1},${my} ${x1},${y1}`, fill: "none", stroke: "rgba(255,255,255,.28)", "stroke-width": 1.2 });
    });
    tree.pos.forEach((p, i) => {
      const here = i === index;
      const r = node("rect", {
        x: p.x * k,
        y: p.y * k,
        width: w,
        height: h,
        rx: Math.min(3, h / 4),
        fill: here ? "var(--deck-nav-accent, #338cff)" : s.visited.has(i) ? "rgba(255,255,255,.55)" : "rgba(255,255,255,.14)",
        stroke: here ? "#fff" : "rgba(255,255,255,.35)",
        "stroke-width": here ? 1.5 : 0.8,
      });
      const title = doc.createElementNS(SVG, "title");
      title.textContent = `${i + 1} · ${slideTitle(s.slides, i, 80)}${i === tree.agenda ? " (agenda: A)" : ""}`;
      r.append(title);
      r.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.go(i);
      });
      if (i === tree.agenda && h >= 8) {
        const t = node("text", { x: p.x * k + w / 2, y: p.y * k + h / 2 + 2.5, "text-anchor": "middle", "font-size": 7, "font-weight": 700, fill: here || !s.visited.has(i) ? "#fff" : "rgba(10,14,20,.8)", "pointer-events": "none" });
        t.textContent = "A";
      }
    });
    box.append(svg);
    return box;
  }
}
