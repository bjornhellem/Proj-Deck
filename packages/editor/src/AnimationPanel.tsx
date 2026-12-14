import type { Animation, Easing, Op, SlideObject } from "@deck/core-wasm";
import type { EditorStore } from "./store";

const TYPES: Animation["type"][] = ["fade", "rise", "pop", "draw", "spin"];
const EASINGS: Easing[] = ["linear", "easeInQuad", "easeOutQuad", "easeInOutQuad", "easeInCubic", "easeOutCubic", "easeInOutCubic", "easeOutBack"];
const SLOTS: { slot: "enter" | "emphasis" | "exit"; label: string; hint: string }[] = [
  { slot: "enter", label: "Enter", hint: "after the slide arrives" },
  { slot: "emphasis", label: "Emphasis", hint: "while the slide is shown" },
  { slot: "exit", label: "Exit", hint: "before the next slide" },
];
const DEFAULT_EASING: Record<string, Easing> = { enter: "easeOutCubic", exit: "easeOutCubic", emphasis: "easeInOutQuad" };

const round = (v: number) => Math.round(v * 100) / 100;

function setAnim(store: EditorStore, id: string, slot: "enter" | "emphasis" | "exit", animation: Animation | null) {
  store.apply({ op: "setAnimation", slide: store.slideId, id, slot, animation });
}

function label(o: SlideObject): string {
  if (o.type === "text") {
    const t = o.text.map((p) => p.runs.map((r) => r.text).join("")).join(" ").trim();
    return t ? `“${t.length > 22 ? t.slice(0, 21) + "…" : t}”` : o.id;
  }
  return o.id;
}

/** Enter / emphasis / exit settings for one object. */
function ObjectAnimations({ store, o }: { store: EditorStore; o: SlideObject }) {
  // Objects that morph skip their enter (arriving) or exit (leaving) animation.
  const slides = store.doc.deck().slides;
  const i = slides.findIndex((s) => s.id === store.slideId);
  const prev = slides[i - 1];
  const morphsIn = !!prev && store.slide.transition?.type === "morph" && store.doc.morphPairs(prev.id, store.slideId).includes(o.id);
  const morphsOut = !!store.morphTarget?.ids.includes(o.id);
  const skipped = { enter: morphsIn ? `It arrives by morph from slide ${i}, so its enter animation is skipped.` : "", exit: morphsOut ? `It morphs into slide ${i + 2}, so its exit animation is skipped.` : "", emphasis: "" };
  return (
    <>
      {SLOTS.map(({ slot, label: name, hint }) => {
        const a = o[slot];
        const patch = (p: Partial<Animation>) => a && setAnim(store, o.id, slot, { ...a, ...p });
        const num = (v: string, min: number) => Math.max(min, Number(v) || 0);
        return (
          <section key={slot} className="anim-slot" data-testid={`anim-${slot}`}>
            <div className="anim-head">
              <strong>{name}</strong> <span className="hint">{hint}</span>
            </div>
            {skipped[slot] && (
              <p className="hint morph-note" data-testid={`anim-${slot}-skipped`}>
                {skipped[slot]}
              </p>
            )}
            <div className="grid2">
              <label className="field">
                <span>Effect</span>
                <select
                  value={a?.type ?? "none"}
                  data-testid={`anim-${slot}-type`}
                  onChange={(e) => {
                    const t = e.target.value;
                    if (t === "none") setAnim(store, o.id, slot, null);
                    else setAnim(store, o.id, slot, a ? { ...a, type: t as Animation["type"] } : { type: t as Animation["type"], duration: slot === "emphasis" ? 0.8 : 0.5 });
                  }}
                >
                  <option value="none">none</option>
                  {TYPES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              {a && (
                <label className="field">
                  <span>Easing</span>
                  <select value={a.easing ?? DEFAULT_EASING[slot]} onChange={(e) => patch({ easing: e.target.value as Easing })}>
                    {EASINGS.map((x) => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </label>
              )}
              {a && (
                <label className="field">
                  <span>Delay (s)</span>
                  <input type="number" step={0.1} min={0} defaultValue={a.delay ?? 0} key={`d${a.delay}`} data-testid={`anim-${slot}-delay`} onBlur={(e) => patch({ delay: round(num(e.target.value, 0)) })} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
                </label>
              )}
              {a && (
                <label className="field">
                  <span>Duration (s)</span>
                  <input type="number" step={0.1} min={0.05} defaultValue={a.duration ?? 0.5} key={`u${a.duration}`} data-testid={`anim-${slot}-duration`} onBlur={(e) => patch({ duration: round(num(e.target.value, 0.05)) })} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
                </label>
              )}
            </div>
          </section>
        );
      })}
    </>
  );
}

/**
 * The slide's build order: animations of one kind, sorted by start time.
 * Order is carried by delays (the format has no separate order field), so
 * moving an item swaps start times with its neighbour.
 */
function BuildList({ store, kind }: { store: EditorStore; kind: "enter" | "exit" }) {
  const items = store.slide.objects
    .map((o, z) => ({ o, a: o[kind], z }))
    .filter((x): x is { o: SlideObject; a: Animation; z: number } => !!x.a)
    .sort((p, q) => (p.a.delay ?? 0) - (q.a.delay ?? 0) || p.z - q.z);
  if (!items.length) return null;
  const apply = (ops: Op[]) => ops.length && store.apply(ops);
  const op = (o: SlideObject, a: Animation, delay: number): Op => ({ op: "setAnimation", slide: store.slideId, id: o.id, slot: kind, animation: { ...a, delay: round(delay) } });
  /** Moves item i to j's place (j = i ± 1) by exchanging start times. */
  const swap = (i: number, j: number) => {
    const [x, y] = [items[i], items[j]];
    const [dx, dy] = [x.a.delay ?? 0, y.a.delay ?? 0];
    if (dx !== dy) return apply([op(x.o, x.a, dy), op(y.o, y.a, dx)]);
    // Same start time: delay whichever should now come second.
    apply([j > i ? op(x.o, x.a, dx + 0.1) : op(y.o, y.a, dy + 0.1)]);
  };
  // One after another, in the current order.
  const sequence = () => {
    let t = 0;
    apply(items.map(({ o, a }) => {
      const r = op(o, a, t);
      t += a.duration ?? 0.5;
      return r;
    }));
  };
  const together = () => apply(items.map(({ o, a }) => op(o, a, 0)));
  return (
    <section className="build-list" data-testid={`build-${kind}`}>
      <div className="anim-head">
        <strong>{kind === "enter" ? "Build in" : "Build out"}</strong>
        <span className="spacer" />
        <button onClick={sequence} title="Play one after another, in this order" data-testid={`build-${kind}-sequence`}>Sequence</button>
        <button onClick={together} title="Start all at once">Together</button>
      </div>
      <ol>
        {items.map(({ o, a }, i) => (
          <li key={o.id} className={store.selection.includes(o.id) ? "on" : ""} onClick={() => store.select([o.id])} data-testid={`build-item-${o.id}`}>
            <span className="name">{label(o)}</span>
            <span className="meta">
              {a.type} · {round(a.delay ?? 0)}s
            </span>
            <button disabled={i === 0} onClick={(e) => (e.stopPropagation(), swap(i, i - 1))} title="Earlier">▲</button>
            <button disabled={i === items.length - 1} onClick={(e) => (e.stopPropagation(), swap(i, i + 1))} title="Later">▼</button>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function AnimationPanel({ store, onPreview }: { store: EditorStore; onPreview: () => void }) {
  const sel = store.selectedObjects;
  return (
    <div className="animation-panel" data-testid="animation-panel">
      <button className="primary wide" onClick={onPreview} title="Play this slide's transition and animations" data-testid="preview-animations">
        ▶ Preview slide
      </button>
      {sel.length === 1 ? (
        <>
          <h4>
            {sel[0].type} <code>{sel[0].id}</code>
          </h4>
          <ObjectAnimations store={store} o={sel[0]} />
        </>
      ) : (
        <p className="hint">{sel.length > 1 ? "Select one object to set its animations." : "Select an object to animate it."}</p>
      )}
      <BuildList store={store} kind="enter" />
      <BuildList store={store} kind="exit" />
    </div>
  );
}
