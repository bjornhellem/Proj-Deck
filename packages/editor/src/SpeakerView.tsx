// Speaker view: a second window for the presenter, kept in step with the audience screen. It
// shows the current slide, what comes next (in a tree deck, where each arrow leads), the speaker
// notes in large type, a timer, the clock and the slide count. Keys pressed here drive the
// presentation, so the laptop can sit on the lectern while the projector shows the slides.
//
// The window is opened by the editor (same origin) and rendered from here with a React root in
// its document, so it shares the deck, fonts and renderer: no second copy of the engine.
import { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildTree, exits, type Presentation } from "@deck/player";
import type { CanvasKit, Fonts } from "@deck/renderer";
import type { EditorStore } from "./store";
import { Thumbnailer } from "./thumbnails";

export interface SpeakerState {
  index: number;
  blank: "black" | "white" | null;
}

/** Opens the speaker window (call from a click or key press, or the browser blocks it). */
export function openSpeakerWindow(): Window | null {
  const w = window.open("", "proj-deck-speaker", "popup,width=1100,height=720");
  if (!w) return null;
  w.document.title = "Speaker view";
  return w;
}

/**
 * Renders the speaker view into `win`. Returns an update function (call on every slide change)
 * and a close function. Closing the window from its own frame calls `onClosed`.
 */
export function mountSpeakerView(win: Window, props: Omit<ViewProps, "state">, onClosed: () => void) {
  const doc = win.document;
  doc.head.innerHTML = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Speaker view</title><style>${CSS}</style>`;
  doc.body.innerHTML = "";
  const host = doc.createElement("div");
  host.id = "speaker";
  doc.body.appendChild(host);
  const root: Root = createRoot(host);
  let state: SpeakerState = { index: 0, blank: null };
  const render = () => root.render(<View {...props} state={state} />);
  // Closed by the person: free the renderer (the window is still alive during pagehide).
  const closed = () => {
    root.unmount();
    onClosed();
  };
  win.addEventListener("pagehide", closed);
  render();
  return {
    win,
    update(next: Partial<SpeakerState>) {
      state = { ...state, ...next };
      render();
    },
    close() {
      win.removeEventListener("pagehide", closed);
      root.unmount();
      win.close();
    },
  };
}

interface ViewProps {
  store: EditorStore;
  ck: CanvasKit;
  fonts: Fonts;
  presentation: Presentation;
  state: SpeakerState;
  win: Window;
}

const ARROWS: { move: "down" | "right" | "left" | "up"; label: string }[] = [
  { move: "down", label: "↓" },
  { move: "right", label: "→" },
  { move: "left", label: "←" },
  { move: "up", label: "↑" },
];

function View({ store, ck, fonts, presentation, state, win }: ViewProps) {
  const thumbs = useRef<Thumbnailer | null>(null);
  if (!thumbs.current) thumbs.current = new Thumbnailer(ck, fonts, store.images);
  useEffect(() => () => thumbs.current?.dispose(), []);

  const deck = store.doc.deck();
  const slides = deck.slides;
  const slide = slides[state.index];
  const tree = buildTree(slides, deck.size);
  if (deck.navigation) tree.active = deck.navigation === "tree";
  // What comes next: the next slide in order, or in a tree deck, where each arrow leads.
  const ahead: { label: string; index: number }[] = tree.active
    ? ARROWS.flatMap(({ move, label }) => {
        // Same rules as the presenter: Left/Right carry on in deck order past the last sibling.
        const t = exits(tree, state.index)[move];
        return t === null ? [] : [{ label, index: t }];
      })
    : state.index + 1 < slides.length
      ? [{ label: "Next", index: state.index + 1 }]
      : [];

  // Timer: runs from when the view opens; pause and reset with the buttons or T / R keys.
  const [started, setStarted] = useState(() => performance.now());
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = win.setInterval(() => tick((n) => n + 1), 500);
    return () => win.clearInterval(id);
  }, [win]);
  const elapsed = ((pausedAt ?? performance.now()) - started) / 1000;
  const toggleTimer = () => {
    if (pausedAt === null) setPausedAt(performance.now());
    else {
      setStarted((s) => s + (performance.now() - pausedAt));
      setPausedAt(null);
    }
  };
  const resetTimer = () => {
    setStarted(performance.now());
    setPausedAt(pausedAt === null ? null : performance.now());
  };

  // Notes size, remembered on this computer.
  const [size, setSize] = useState(() => {
    try {
      return Number(localStorage.getItem("proj-deck/notes-size")) || 28;
    } catch {
      return 28;
    }
  });
  const resize = (d: number) => {
    const next = Math.max(14, Math.min(72, size + d));
    setSize(next);
    try {
      localStorage.setItem("proj-deck/notes-size", String(next));
    } catch {
      /* private mode */
    }
  };

  // Keys here drive the presentation; a few are the speaker view's own.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest?.("button") && (e.key === " " || e.key === "Enter")) return;
      if (e.key === "t" || e.key === "T") return toggleTimer();
      if (e.key === "r" || e.key === "R") return resetTimer();
      if (e.key === "+" || e.key === "=") return resize(2);
      if (e.key === "-") return resize(-2);
      presentation.handleKey(e);
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  });

  const current = useRef<HTMLCanvasElement>(null);
  const nexts = useRef<(HTMLCanvasElement | null)[]>([]);
  // Redraw the pictures only when the slide (or the deck) changes, not on every timer tick.
  const aheadKey = ahead.map((a) => a.index).join(",");
  useEffect(() => {
    if (current.current && slide) thumbs.current!.render(store, slide.id, current.current, 640);
    ahead.forEach((a, i) => {
      const el = nexts.current[i];
      if (el) thumbs.current!.render(store, slides[a.index].id, el, ahead.length > 1 ? 220 : 360);
    });
  }, [state.index, aheadKey, store.doc.rev]); // eslint-disable-line react-hooks/exhaustive-deps

  const clock = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const notes = slide?.notes?.trim();
  return (
    <div className="sv">
      <header>
        <div className="timer" title="T pauses, R resets">
          <span className={pausedAt !== null ? "paused" : ""}>{fmt(elapsed)}</span>
          <button onClick={toggleTimer}>{pausedAt === null ? "Pause" : "Resume"}</button>
          <button onClick={resetTimer}>Reset</button>
        </div>
        <div className="count">
          Slide {state.index + 1} of {slides.length}
          {state.blank && <span className="blank-flag">Screen {state.blank === "black" ? "black" : "white"} (any key shows it)</span>}
        </div>
        <div className="clock">{clock}</div>
      </header>
      <main>
        <section className="now">
          <canvas ref={current} />
          <div className="nav">
            <button onClick={() => presentation.prev()} title="Previous (←, PageUp)">
              ◀ Back
            </button>
            {tree.active && (
              <button onClick={() => presentation.move("agenda")} title="Agenda (A)">
                Agenda
              </button>
            )}
            <button onClick={() => presentation.setBlank("black")} title="Black screen (B)">
              Black
            </button>
            <button className="primary" onClick={() => presentation.next()} title="Next (→, Space, PageDown)">
              Next ▶
            </button>
          </div>
        </section>
        <aside>
          <div className="ahead">
            <h2>{tree.active ? "Where the arrows go" : "Next"}</h2>
            {ahead.length ? (
              <div className={`ahead-list ${ahead.length > 1 ? "many" : ""}`}>
                {ahead.map((a, i) => (
                  <figure key={a.label}>
                    <canvas ref={(el) => (nexts.current[i] = el)} />
                    <figcaption>
                      <b>{a.label}</b> {a.index + 1}. {titleOf(slides[a.index])}
                    </figcaption>
                  </figure>
                ))}
              </div>
            ) : (
              <p className="end">End of the presentation</p>
            )}
          </div>
          <div className="notes">
            <h2>
              Notes
              <span className="sizes">
                <button onClick={() => resize(-2)} title="Smaller (−)">
                  A−
                </button>
                <button onClick={() => resize(2)} title="Larger (+)">
                  A+
                </button>
              </span>
            </h2>
            <div className="notes-text" style={{ fontSize: size }} data-testid="speaker-notes">
              {notes ? notes.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>) : <p className="empty">No notes for this slide. Add them in the editor's slide panel.</p>}
            </div>
          </div>
        </aside>
      </main>
    </div>
  );
}

function fmt(s: number): string {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return `${h ? h + ":" : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(sec).padStart(2, "0")}`;
}

/** A short label for a slide: its first text, if any. */
function titleOf(s: { objects: { type: string; text?: { runs: { text: string }[] }[] }[] }): string {
  const t = s.objects.find((o) => o.type === "text" && o.text);
  const words = t?.text?.flatMap((p) => p.runs.map((r) => r.text)).join(" ").trim() ?? "";
  return words.length > 48 ? words.slice(0, 47) + "…" : words;
}

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:#15181c;color:#e8eaed;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}
#speaker,.sv{height:100%}
.sv{display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:16px;padding:10px 16px;border-bottom:1px solid #2a2f36}
.timer{display:flex;align-items:center;gap:8px}
.timer span{font:600 30px/1 ui-monospace,SFMono-Regular,Menlo,monospace;min-width:5ch}
.timer span.paused{color:#f0b429}
.count{flex:1;text-align:center;font-size:16px;color:#aab1ba}
.blank-flag{margin-left:12px;padding:2px 8px;border-radius:4px;background:#f0b429;color:#111;font-weight:600}
.clock{font:600 22px/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#aab1ba}
main{flex:1;display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:16px;padding:16px;min-height:0}
.now{display:flex;flex-direction:column;gap:12px;min-height:0}
.now canvas{width:100%;height:auto;border-radius:6px;box-shadow:0 4px 24px rgba(0,0,0,.5);background:#000}
.nav{display:flex;gap:8px}
.nav .primary{margin-left:auto}
aside{display:flex;flex-direction:column;gap:16px;min-height:0}
h2{margin:0 0 8px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#8a939d;display:flex;align-items:center}
.ahead-list{display:flex;flex-direction:column;gap:8px}
.ahead-list.many{display:grid;grid-template-columns:1fr 1fr}
figure{margin:0}
figure canvas{width:100%;height:auto;border-radius:4px;background:#000;opacity:.92}
figcaption{font-size:12px;color:#aab1ba;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
figcaption b{color:#e8eaed}
.end{color:#8a939d}
.notes{flex:1;display:flex;flex-direction:column;min-height:0}
.sizes{margin-left:auto;display:flex;gap:4px}
.notes-text{flex:1;overflow-y:auto;line-height:1.45;padding-right:8px}
.notes-text p{margin:0 0 .6em;white-space:pre-wrap}
.notes-text .empty{color:#6b737c;font-size:16px}
button{background:#262b31;color:#e8eaed;border:1px solid #3a4048;border-radius:6px;padding:6px 12px;font:inherit;cursor:pointer}
button:hover{background:#30363e}
button.primary{background:#3b6ef5;border-color:#3b6ef5}
button.primary:hover{background:#4d7cf7}
@media (max-width:820px){main{grid-template-columns:1fr}}
`;
