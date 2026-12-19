import { useEffect, useRef } from "react";
import { Presentation } from "@deck/player";
import type { CanvasKit, Fonts } from "@deck/renderer";
import type { EditorStore } from "./store";
import { mountSpeakerView, openSpeakerWindow } from "./SpeakerView";

/**
 * Full-window presenter over the editor, using the same Presentation as the player. With
 * `speakerWindow` (opened by the click that started presenting) or the S key, a speaker view
 * with notes, what's next and a timer follows along in a second window.
 */
export function Presenter({ store, ck, fonts, onClose, speakerWindow }: { store: EditorStore; ck: CanvasKit; fonts: Fonts; onClose: () => void; speakerWindow?: Window | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current!;
    const start = store.doc.deck().slides.findIndex((s) => s.id === store.slideId);
    let speaker: ReturnType<typeof mountSpeakerView> | null = null;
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
      onSlideChange: (i) => {
        store.slideId = store.doc.deck().slides[i].id;
        speaker?.update({ index: i });
      },
      onBlank: (blank) => speaker?.update({ blank }),
    });
    const attach = (win: Window | null) => {
      if (!win) return store.showError("The browser blocked the speaker window. Allow pop-ups for this site, then press S.");
      // Already showing there (window.open by name returns the same window): just bring it forward.
      if (speaker && speaker.win === win && !win.closed) return void win.focus();
      speaker?.close();
      speaker = mountSpeakerView(win, { store, ck, fonts, presentation: p, win }, () => (speaker = null));
      speaker.update({ index: Math.max(0, start), blank: p.blanked });
    };
    if (speakerWindow) attach(speakerWindow);
    // S opens (or brings back) the speaker view; F goes fullscreen. A key press counts as the
    // person's action, so the browser allows both. (Opening the speaker window with the click
    // that starts presenting uses up that click, so the audience screen then needs F.)
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        attach(openSpeakerWindow());
      } else if ((e.key === "f" || e.key === "F") && !document.fullscreenElement) {
        e.preventDefault();
        void p.enterFullscreen();
      }
    };
    window.addEventListener("keydown", onKey);
    (window as unknown as { __presentation: Presentation }).__presentation = p;
    void p.enterFullscreen();
    container.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      speaker?.close();
      p.dispose();
      delete (window as unknown as { __presentation?: Presentation }).__presentation;
    };
  }, [store, ck, fonts, onClose, speakerWindow]);
  return <div ref={ref} className="presenter" data-testid="presenter" />;
}
