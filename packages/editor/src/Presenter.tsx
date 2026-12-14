import { useEffect, useRef } from "react";
import { Presentation } from "@deck/player";
import type { CanvasKit, Fonts } from "@deck/renderer";
import type { EditorStore } from "./store";

/** Full-window presenter over the editor, using the same Presentation as the player. */
export function Presenter({ store, ck, fonts, onClose }: { store: EditorStore; ck: CanvasKit; fonts: Fonts; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current!;
    const start = store.doc.deck().slides.findIndex((s) => s.id === store.slideId);
    const p = new Presentation({
      ck,
      fonts,
      doc: store.doc,
      assets: store.assets,
      container,
      start,
      keyTarget: window,
      onExit: onClose,
      // Follow along in the editor, so closing the presenter lands on the last slide shown.
      onSlideChange: (i) => (store.slideId = store.doc.deck().slides[i].id),
    });
    (window as unknown as { __presentation: Presentation }).__presentation = p;
    void p.enterFullscreen();
    container.focus();
    return () => {
      p.dispose();
      delete (window as unknown as { __presentation?: Presentation }).__presentation;
    };
  }, [store, ck, fonts, onClose]);
  return <div ref={ref} className="presenter" data-testid="presenter" />;
}
