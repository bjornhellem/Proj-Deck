import { useEffect, useRef } from "react";
import type { CanvasKit, Fonts } from "@deck/renderer";
import { buildTree, exits, slideTitle } from "@deck/player";
import { Thumbnailer } from "./thumbnails";
import { indentSlide } from "./commands";
import type { EditorStore } from "./store";

const NODE_W = 150;
const PAD = 24;
const CAPTION = 18;

/**
 * The deck as the presenter flies it: every slide in its place on the map (children under
 * their parent, siblings side by side), linked like an org chart. Click to select a slide,
 * double-click to edit it; the arrow keys move the selection exactly as they would when
 * presenting, so you can rehearse the route. Indent / outdent reshape the map in place.
 */
export function SlideMap({ store, ck, fonts, onClose }: { store: EditorStore; ck: CanvasKit; fonts: Fonts; onClose: () => void }) {
  const deck = store.doc.deck();
  const slides = deck.slides;
  const tree = buildTree(slides, deck.size);
  const current = Math.max(0, slides.findIndex((s) => s.id === store.slideId));
  const k = NODE_W / deck.size.w;
  const nodeH = deck.size.h * k;
  const width = Math.max(...tree.pos.map((p) => p.x)) * k + NODE_W + PAD * 2;
  const height = Math.max(...tree.pos.map((p) => p.y)) * k + nodeH + CAPTION + PAD * 2;
  const at = (i: number) => ({ x: tree.pos[i].x * k + PAD, y: tree.pos[i].y * k + PAD });

  const thumbs = useRef<Thumbnailer | null>(null);
  const canvases = useRef(new Map<string, HTMLCanvasElement>());
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    thumbs.current = new Thumbnailer(ck, fonts, store.images);
    return () => thumbs.current?.dispose();
  }, [ck, fonts, store]);
  // Redraw on every change (cheap at this size, and the map is only open briefly).
  useEffect(() => {
    for (const [id, el] of canvases.current) thumbs.current?.render(store, id, el, NODE_W);
  });
  // Keep the selected slide in view.
  useEffect(() => {
    const el = scroller.current?.querySelector<HTMLElement>(".map-node.current");
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const keys: Record<string, "up" | "down" | "left" | "right"> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
      let to: number | null = null;
      if (e.key === "Escape" || e.key === "Enter") onClose();
      else if (keys[e.key]) to = exits(buildTree(store.doc.deck().slides, deck.size), current)[keys[e.key]];
      else if (e.key === "a" || e.key === "A") to = tree.agenda;
      else return;
      e.preventDefault();
      e.stopPropagation();
      if (to !== null) store.setSlide(slides[to].id);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const e = exits(tree, current);
  const route = new Map<number, string>();
  if (tree.active) {
    for (const [dir, arrow] of [["up", "↑"], ["down", "↓"], ["left", "←"], ["right", "→"]] as const) {
      const t = e[dir];
      if (t !== null) route.set(t, route.has(t) ? `${route.get(t)} ${arrow}` : arrow);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(ev) => ev.target === ev.currentTarget && onClose()}>
      <div className="modal map-modal" data-testid="slide-map">
        <div className="map-head">
          <h3>Slide map</h3>
          <span className="hint">
            {tree.active
              ? "How the presenter moves: ↓ into a topic, ↑ back out, ← → to the next one beside it, A to the agenda. Try the arrow keys here."
              : "No slide sits under another yet, so the deck presents in a straight line. Use “Under previous →” to build a map."}
          </span>
        </div>
        <div className="map-scroll" ref={scroller}>
          <div className="map-canvas" style={{ width, height }}>
            <svg width={width} height={height} className="map-links">
              {tree.parent.map((p, i) => {
                if (p < 0) return null;
                const a = at(p);
                const z = at(i);
                const x0 = a.x + NODE_W / 2;
                const y0 = a.y + nodeH + CAPTION;
                const x1 = z.x + NODE_W / 2;
                const y1 = z.y;
                const my = (y0 + y1) / 2;
                const hot = (p === current && i === e.down) || (i === current && p === e.up);
                return <path key={i} d={`M${x0},${y0} C${x0},${my} ${x1},${my} ${x1},${y1}`} className={hot ? "hot" : ""} />;
              })}
            </svg>
            {slides.map((s, i) => {
              const { x, y } = at(i);
              return (
                <div
                  key={s.id}
                  className={`map-node ${i === current ? "current" : ""} ${route.has(i) ? "next" : ""}`}
                  style={{ left: x, top: y, width: NODE_W }}
                  onClick={() => store.setSlide(s.id)}
                  onDoubleClick={() => {
                    store.setSlide(s.id);
                    onClose();
                  }}
                  title={`${i + 1} · ${slideTitle(slides, i, 80)}`}
                  data-testid={`map-${s.id}`}
                >
                  <canvas
                    ref={(el) => {
                      if (el) canvases.current.set(s.id, el);
                      else canvases.current.delete(s.id);
                    }}
                    style={{ width: NODE_W, height: nodeH }}
                  />
                  <div className="map-caption">
                    <span className="num">{i + 1}</span>
                    <span className="t">{slideTitle(slides, i, 22)}</span>
                    {route.has(i) && <span className="route">{route.get(i)}</span>}
                  </div>
                  {tree.active && i === tree.agenda && (
                    <span className="badge agenda" title="Agenda: the A key returns here">
                      A
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div className="row modal-actions">
          <button onClick={() => indentSlide(store, -1)} disabled={tree.parent[current] < 0} title="Move the selected slide up a level">
            ← Out a level
          </button>
          <button onClick={() => indentSlide(store, 1)} disabled={current === 0} title="Put the selected slide under the slide above it in the list">
            Under previous →
          </button>
          <span className="spacer" />
          <span className="hint">Double-click a slide to edit it</span>
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
