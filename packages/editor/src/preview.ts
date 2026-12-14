// Preview of a slide's arrival in the editor: the previous slide, its exits, the
// transition (incl. morph) and this slide's enter/emphasis animations — played by
// the same Presentation the presenter and player use, over the canvas area.
import { Presentation } from "@deck/player";
import type { CanvasKit, Fonts } from "@deck/renderer";
import type { EditorStore } from "./store";

export function previewSlide(store: EditorStore, ck: CanvasKit, fonts: Fonts): (() => void) | null {
  const host = store.canvasHost;
  if (!host) return null;
  store.endTextEdit();
  const slides = store.doc.deck().slides;
  const index = slides.findIndex((s) => s.id === store.slideId);
  const box = document.createElement("div");
  box.className = "preview";
  box.dataset.testid = "preview";
  host.appendChild(box);

  let done = false;
  let timer = 0;
  const close = () => {
    if (done) return;
    done = true;
    clearInterval(timer);
    p.dispose();
    box.remove();
    delete (window as unknown as { __preview?: Presentation }).__preview;
  };
  const p = new Presentation({ ck, fonts, doc: store.doc, assets: store.assets, container: box, start: Math.max(0, index - 1), onExit: close });
  (window as unknown as { __preview?: Presentation }).__preview = p;
  box.focus();
  if (index > 0) {
    // From the previous slide, fully built, into this one.
    p.goto(index - 1);
    p.next();
  }
  // Close a moment after everything has played (or on click / Esc).
  let idleSince = 0;
  timer = window.setInterval(() => {
    const s = p.state();
    if (s.index === index && s.phase === "idle") {
      idleSince ||= performance.now();
      if (performance.now() - idleSince > 700) close();
    } else idleSince = 0;
  }, 100);
  box.addEventListener("click", (e) => {
    e.stopPropagation();
    close();
  }, { capture: true });
  return close;
}
