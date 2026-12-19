import { useEffect, useRef, useState } from "react";
import type { CanvasKit, Fonts } from "@deck/renderer";
import { THUMB_W, Thumbnailer } from "./thumbnails";
import { buildTree, type SlideTree } from "@deck/player";
import { addSlide, deleteSlide, duplicateSlide, indentSlide } from "./commands";
import { SlideMap } from "./SlideMap";
import type { EditorStore } from "./store";

/** Tree navigation: indent per level in the slide list. */
const INDENT = 16;
/** Deeper levels than this share the last column. */
const MAX_LEVELS = 4;

type Guide = "pipe" | "tee" | "elbow" | "blank";

/**
 * The lines drawn left of a slide in the list, one per level, like a file tree: a branch into
 * this slide (├ or └ when it's the last child) and a line passing by for each ancestor that
 * still has slides coming below it.
 */
function guides(tree: SlideTree, i: number): Guide[] {
  const isLast = (j: number) => {
    const sibs = tree.children[tree.parent[j]];
    return sibs[sibs.length - 1] === j;
  };
  const out: Guide[] = [];
  let j = i;
  while (tree.parent[j] >= 0) {
    out.unshift(j === i ? (isLast(j) ? "elbow" : "tee") : isLast(j) ? "blank" : "pipe");
    j = tree.parent[j];
  }
  return out.slice(-MAX_LEVELS);
}

interface Props {
  store: EditorStore;
  ck: CanvasKit;
  fonts: Fonts;
}

export function SlideList({ store, ck, fonts }: Props) {
  const slides = store.doc.deck().slides;
  const tree = buildTree(slides, store.doc.deck().size);
  const canvases = useRef(new Map<string, HTMLCanvasElement>());
  const thumbs = useRef<Thumbnailer | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [map, setMap] = useState(false);

  useEffect(() => {
    thumbs.current = new Thumbnailer(ck, fonts, store.images);
    return () => thumbs.current?.dispose();
  }, [ck, fonts, store]);

  // Redraw stale thumbnails shortly after edits settle (not during drags).
  useEffect(() => {
    const t = setTimeout(() => {
      for (const id of [...store.staleThumbs]) {
        const el = canvases.current.get(id);
        if (el && thumbs.current) {
          thumbs.current.render(store, id, el);
          store.staleThumbs.delete(id);
        }
      }
    }, 120);
    return () => clearTimeout(t);
  });

  const drop = () => {
    if (dragId !== null && dropIndex !== null) {
      const from = slides.findIndex((s) => s.id === dragId);
      const to = dropIndex > from ? dropIndex - 1 : dropIndex;
      if (to !== from) store.apply({ op: "moveSlide", id: dragId, index: to });
    }
    setDragId(null);
    setDropIndex(null);
  };

  return (
    <aside className="slide-list" data-testid="slide-list">
      <div className="slide-list-items" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
        {slides.map((s, i) => {
          const g = tree.active ? guides(tree, i) : [];
          return (
          <div
            key={s.id}
            className={`thumb ${s.id === store.slideId ? "current" : ""} ${dropIndex === i ? "drop-before" : ""} ${dropIndex === slides.length && i === slides.length - 1 ? "drop-after" : ""}`}
            draggable
            onDragStart={() => setDragId(s.id)}
            onDragOver={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setDropIndex(e.clientY < r.top + r.height / 2 ? i : i + 1);
            }}
            onDragEnd={() => {
              setDragId(null);
              setDropIndex(null);
            }}
            onClick={() => store.setSlide(s.id)}
            data-testid={`thumb-${s.id}`}
          >
            <span className="thumb-num">{i + 1}</span>
            {g.length > 0 && (
              <span className="tree-guides" style={{ width: g.length * INDENT }} aria-hidden>
                {g.map((kind, l) => (
                  <span key={l} className={`guide ${kind}`} style={{ left: l * INDENT, width: INDENT }} />
                ))}
              </span>
            )}
            <canvas
              ref={(el) => {
                if (el && !canvases.current.has(s.id)) store.staleThumbs.add(s.id);
                if (el) canvases.current.set(s.id, el);
                else canvases.current.delete(s.id);
              }}
              style={{ width: THUMB_W - g.length * INDENT, aspectRatio: `${store.doc.deck().size.w} / ${store.doc.deck().size.h}` }}
            />
            {s.transition?.type === "morph" && <span className="badge" title="Morph transition">M</span>}
            {tree.active && i === tree.agenda && (
              <span className="badge agenda" title="Agenda: the A key returns here when presenting">
                A
              </span>
            )}
            {tree.active && tree.children[i].length > 0 && (
              <span className="badge kids" title={`${tree.children[i].length} slide${tree.children[i].length > 1 ? "s" : ""} under this one (↓ when presenting)`}>
                ↓{tree.children[i].length}
              </span>
            )}
          </div>
          );
        })}
      </div>
      <div className="slide-list-actions">
        <button onClick={() => addSlide(store)} title="New slide">+ Slide</button>
        <button onClick={() => duplicateSlide(store)} title="Duplicate slide">Duplicate</button>
        <button onClick={() => deleteSlide(store)} title="Delete slide">Delete</button>
        <button onClick={() => indentSlide(store, -1)} title="Move this slide up a level (tree navigation)" data-testid="slide-outdent">
          ←
        </button>
        <button onClick={() => indentSlide(store, 1)} title="Put this slide under the slide above it (tree navigation)" data-testid="slide-indent">
          →
        </button>
        <button onClick={() => setMap(true)} title="See the deck as a map, the way the presenter moves through it" data-testid="slide-map-open">
          Map
        </button>
      </div>
      {map && <SlideMap store={store} ck={ck} fonts={fonts} onClose={() => setMap(false)} />}
    </aside>
  );
}
