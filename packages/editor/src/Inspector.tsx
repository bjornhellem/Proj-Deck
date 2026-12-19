import { useEffect, useState } from "react";
import type { Easing, Op, Paragraph, Props as OpProps, Run, SlideObject, Theme } from "@deck/core-wasm";
import { addAssetFile } from "./media";
import { textFormat } from "./text/format";
import { AnimationPanel } from "./AnimationPanel";
import * as cmd from "./commands";
import { THEME_PRESETS, withPreset } from "./themes";
import { parseCsv, refreshTables, toCsv } from "./csv";
import type { EditorStore } from "./store";
import { buildTree, exits, slideTitle } from "@deck/player";

const EASINGS: Easing[] = ["linear", "easeInQuad", "easeOutQuad", "easeInOutQuad", "easeInCubic", "easeOutCubic", "easeInOutCubic", "easeOutBack"];
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

/** A text/number input that commits on Enter or blur, and resyncs when the value changes elsewhere. */
function Field({ label, value, onCommit, type = "number", step, testId }: { label: string; value: string | number; onCommit: (v: string) => void; type?: string; step?: number; testId?: string }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    if (draft !== String(value)) onCommit(draft);
  };
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type={type}
        step={step}
        value={draft}
        data-testid={testId}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            // Don't let the Enter reach the text editor once focus returns to it.
            e.preventDefault();
            (e.target as HTMLInputElement).blur();
          }
          if (e.key === "Escape") setDraft(String(value));
        }}
      />
    </label>
  );
}

const fmt = (n: number) => Math.round(n * 100) / 100;

/** Colour editor: free text (hex or theme.x), a native picker, and theme swatches. */
function ColorField({ label, value, theme, onChange, allowNone = true }: { label: string; value: string | undefined; theme: Theme; onChange: (v: string | null) => void; allowNone?: boolean }) {
  const resolved = value?.startsWith("theme.") ? theme.colors[value.slice(6)] : value;
  return (
    <div className="field color-field">
      <span>{label}</span>
      <div className="color-row">
        <input type="color" value={(resolved ?? "#000000").slice(0, 7)} onChange={(e) => onChange(e.target.value)} title="Pick a colour" />
        <Field label="" type="text" value={value ?? ""} onCommit={(v) => onChange(v.trim() === "" ? null : v.trim())} />
      </div>
      <div className="swatches">
        {Object.entries(theme.colors).map(([name, hex]) => (
          <button key={name} className={`swatch ${value === `theme.${name}` ? "on" : ""}`} style={{ background: hex }} title={`theme.${name}`} onClick={() => onChange(`theme.${name}`)} />
        ))}
        {allowNone && (
          <button className={`swatch none ${value === undefined ? "on" : ""}`} title="None" onClick={() => onChange(null)}>
            ∅
          </button>
        )}
      </div>
    </div>
  );
}

/** The right-hand panel: Design (properties) and Animate tabs. */
export function Inspector({ store, onPreview, families }: { store: EditorStore; onPreview: () => void; families: string[] }) {
  const [tab, setTab] = useState<"design" | "animate">("design");
  return (
    <div className="inspector-wrap">
      <div className="tabs" role="tablist">
        {(["design", "animate"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)} data-testid={`tab-${t}`}>
            {t === "design" ? "Design" : "Animate"}
          </button>
        ))}
      </div>
      {tab === "design" ? (
        <DesignInspector store={store} families={families} />
      ) : (
        <aside className="inspector">
          <AnimationPanel store={store} onPreview={onPreview} />
        </aside>
      )}
    </div>
  );
}

function DesignInspector({ store, families }: { store: EditorStore; families: string[] }) {
  const sel = store.selectedObjects;
  const theme = store.doc.deck().theme;
  if (sel.length === 1) return <ObjectInspector store={store} o={sel[0]} theme={theme} />;
  if (sel.length > 1)
    return (
      <aside className="inspector" data-testid="inspector">
        <h3>{sel.length} objects</h3>
        <AlignTools store={store} count={sel.length} />
        <p className="hint">Drag to move together. Ctrl/Cmd+G groups them.</p>
      </aside>
    );
  return <SlideInspector store={store} theme={theme} families={families} />;
}

const ALIGNS: { how: cmd.Align; label: string; title: string }[] = [
  { how: "left", label: "⇤", title: "Align left edges" },
  { how: "center", label: "↔", title: "Align horizontal centres" },
  { how: "right", label: "⇥", title: "Align right edges" },
  { how: "top", label: "⤒", title: "Align top edges" },
  { how: "middle", label: "↕", title: "Align vertical centres" },
  { how: "bottom", label: "⤓", title: "Align bottom edges" },
];

/** Align buttons (to the selection, or to the slide for one object) and, for three or more, distribute. */
function AlignTools({ store, count }: { store: EditorStore; count: number }) {
  const to = count === 1 ? " to the slide" : "";
  return (
    <div className="field">
      <span>{count === 1 ? "Align to slide" : "Align"}</span>
      <div className="row tight">
        {ALIGNS.map((a) => (
          <button key={a.how} className="toggle" title={a.title + to} onClick={() => cmd.align(store, a.how)} data-testid={`align-${a.how}`}>
            {a.label}
          </button>
        ))}
      </div>
      {count >= 3 && (
        <div className="row tight">
          <button onClick={() => cmd.distribute(store, "h")} title="Equal horizontal gaps" data-testid="distribute-h">
            Distribute ↔
          </button>
          <button onClick={() => cmd.distribute(store, "v")} title="Equal vertical gaps" data-testid="distribute-v">
            Distribute ↕
          </button>
        </div>
      )}
    </div>
  );
}

function ObjectInspector({ store, o, theme }: { store: EditorStore; o: SlideObject; theme: Theme }) {
  const slide = store.slideId;
  const update = (props: OpProps) => store.apply({ op: "updateObject", slide, id: o.id, props });
  const num = (key: string) => (v: string) => {
    const n = Number(v);
    if (v.trim() === "" || !Number.isFinite(n)) return store.showError(`${key} must be a number`);
    update({ [key]: n });
  };
  return (
    <aside className="inspector" data-testid="inspector">
      <h3>
        {o.type} <code>{o.id}</code>
      </h3>
      <div className="grid2">
        <Field label="X" value={fmt(o.x)} onCommit={num("x")} testId="prop-x" />
        <Field label="Y" value={fmt(o.y)} onCommit={num("y")} testId="prop-y" />
        <Field label="W" value={fmt(o.w)} onCommit={num("w")} testId="prop-w" />
        <Field label="H" value={fmt(o.h)} onCommit={num("h")} testId="prop-h" />
        <Field label="Rotation" value={fmt(o.rotation ?? 0)} onCommit={num("rotation")} testId="prop-rotation" />
        <Field label="Opacity" value={o.opacity ?? 1} step={0.05} onCommit={num("opacity")} testId="prop-opacity" />
      </div>
      {!o.locked && <AlignTools store={store} count={1} />}
      {(o.type === "rect" || o.type === "ellipse" || o.type === "path") && (
        <>
          <ColorField label="Fill" value={o.fill} theme={theme} onChange={(v) => update({ fill: v })} />
          <ColorField label="Stroke" value={o.stroke} theme={theme} onChange={(v) => update({ stroke: v })} />
          <div className="grid2">
            <Field label="Stroke width" value={o.strokeWidth ?? 1} onCommit={num("strokeWidth")} />
            {o.type === "rect" && <Field label="Radius" value={o.radius ?? 0} onCommit={num("radius")} testId="prop-radius" />}
          </div>
        </>
      )}
      {o.type === "path" && <Field label="Path (0–100 box)" type="text" value={o.d} onCommit={(d) => update({ d })} />}
      {(o.type === "image" || o.type === "video" || o.type === "embed") && <MediaInspector store={store} o={o} />}
      {o.type === "text" && <TextInspector store={store} id={o.id} theme={theme} />}
      {o.type === "table" && <TableInspector store={store} o={o} theme={theme} />}
      {store.morphTarget?.ids.includes(o.id) && (
        <p className="hint morph-note" data-testid="morph-note">
          Morphs into slide {store.morphTarget.index + 1} (same id there).
        </p>
      )}
      <div className="checks">
        <label>
          <input type="checkbox" checked={!!o.locked} onChange={(e) => update({ locked: e.target.checked || null })} /> Locked
        </label>
        <label>
          <input type="checkbox" checked={!!o.hidden} onChange={(e) => update({ hidden: e.target.checked || null })} /> Hidden
        </label>
      </div>
    </aside>
  );
}

/**
 * Text formatting. While editing in place it applies to the selection (or the
 * next typed text); otherwise to all of the box's text.
 */
function TextInspector({ store, id, theme }: { store: EditorStore; id: string; theme: Theme }) {
  const f = textFormat(store, id);
  if (!f) return null;
  const { run, para } = f;
  const weight = run.weight ?? 400;
  const toggle = (on: boolean, label: string, title: string, fn: () => void, testId: string) => (
    <button key={testId} className={`toggle ${on ? "on" : ""}`} title={title} onMouseDown={(e) => e.preventDefault()} onClick={fn} data-testid={testId}>
      {label}
    </button>
  );
  return (
    <div className="text-props" data-testid="text-props">
      <p className="hint">{f.editing ? "Formatting applies to the selected text." : "Double-click the text (or press Enter) to edit it. Formatting here applies to the whole box."}</p>
      {!f.editing && (
        <button onClick={() => store.startTextEdit(id)} data-testid="edit-text">
          Edit text
        </button>
      )}
      <div className="row tight">
        {toggle(weight >= 600, "B", "Bold (Ctrl/Cmd+B)", () => f.setRun({ weight: weight >= 600 ? null : 700 }), "fmt-bold")}
        {toggle(!!run.italic, "I", "Italic (Ctrl/Cmd+I)", () => f.setRun({ italic: !run.italic }), "fmt-italic")}
        {toggle(!!run.underline, "U", "Underline (Ctrl/Cmd+U)", () => f.setRun({ underline: !run.underline }), "fmt-underline")}
        <span className="sep" />
        {(["left", "center", "right", "justify"] as const).map((a) =>
          toggle((para.align ?? "left") === a, { left: "⇤", center: "↔", right: "⇥", justify: "≡" }[a], `Align ${a}`, () => f.setPara({ align: a === "left" ? null : a }), `fmt-align-${a}`),
        )}
      </div>
      <div className="row tight">
        {toggle(para.bullet === "disc", "•", "Bullets (Ctrl/Cmd+Shift+8)", () => f.setPara({ bullet: para.bullet === "disc" ? null : "disc" }), "fmt-bullets")}
        {toggle(para.bullet === "number", "1.", "Numbering (Ctrl/Cmd+Shift+7)", () => f.setPara({ bullet: para.bullet === "number" ? null : "number" }), "fmt-numbers")}
        <span className="sep" />
        {toggle(false, "⇠", "Decrease indent (Shift+Tab)", () => f.setPara((p) => ({ level: Math.max(0, (p.level ?? 0) - 1) })), "fmt-outdent")}
        {toggle(false, "⇢", "Increase indent (Tab)", () => f.setPara((p) => ({ level: Math.min(8, (p.level ?? 0) + 1) })), "fmt-indent")}
      </div>
      <div className="grid2">
        <label className="field">
          <span>Font</span>
          <select value={run.font ?? "theme.body"} onChange={(e) => f.setRun({ font: e.target.value === "theme.body" ? null : e.target.value })} data-testid="fmt-font">
            {Object.keys(theme.fonts).map((k) => (
              <option key={k} value={`theme.${k}`}>
                {k} ({theme.fonts[k]})
              </option>
            ))}
          </select>
        </label>
        <Field label="Size" value={run.size ?? 32} onCommit={(v) => Number(v) > 0 && f.setRun({ size: Number(v) })} testId="fmt-size" />
        <label className="field">
          <span>Weight</span>
          <select value={weight} onChange={(e) => f.setRun({ weight: Number(e.target.value) })} data-testid="fmt-weight">
            {WEIGHTS.map((w) => (
              <option key={w}>{w}</option>
            ))}
          </select>
        </label>
        <Field label="Line height" value={para.lineHeight ?? 1.2} step={0.05} onCommit={(v) => f.setPara({ lineHeight: Number(v) === 1.2 ? null : Number(v) })} />
      </div>
      <ColorField label="Colour" value={run.color ?? "theme.fg"} theme={theme} allowNone={false} onChange={(c) => f.setRun({ color: c === "theme.fg" ? null : c })} />
    </div>
  );
}

function SlideInspector({ store, theme, families }: { store: EditorStore; theme: Theme; families: string[] }) {
  const s = store.slide;
  const t = s.transition;
  const setTransition = (patch: Partial<NonNullable<typeof t>> | null) =>
    store.apply({ op: "setTransition", slide: s.id, transition: patch === null ? null : { type: "fade", ...t, ...patch } } as Op);
  const [notes, setNotes] = useState(s.notes ?? "");
  useEffect(() => setNotes(s.notes ?? ""), [s.notes, s.id]);
  return (
    <aside className="inspector" data-testid="inspector">
      <h3>
        Slide <code>{s.id}</code>
      </h3>
      <ColorField label="Background" value={s.background ?? "theme.bg"} theme={theme} allowNone={false} onChange={(v) => store.apply({ op: "updateSlide", id: s.id, props: { background: v } })} />
      <div className="grid2">
        <label className="field">
          <span>Transition in</span>
          <select data-testid="prop-transition" value={t?.type ?? "none"} onChange={(e) => (e.target.value === "none" ? setTransition(null) : setTransition({ type: e.target.value as "fade" | "morph" }))}>
            <option value="none">none</option>
            <option value="fade">fade</option>
            <option value="morph">morph</option>
          </select>
        </label>
        {t && <Field label="Duration (s)" value={t.duration ?? 0.6} step={0.1} onCommit={(v) => setTransition({ duration: Number(v) })} />}
      </div>
      {t && (
        <label className="field">
          <span>Easing</span>
          <select value={t.easing ?? "easeInOutCubic"} onChange={(e) => setTransition({ easing: e.target.value as Easing })}>
            {EASINGS.map((e) => (
              <option key={e}>{e}</option>
            ))}
          </select>
        </label>
      )}
      <NavigationFields store={store} />
      <AmbientFields store={store} theme={theme} />
      <SoundFields store={store} />
      <label className="field">
        <span>Speaker notes</span>
        <textarea rows={6} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (s.notes ?? "") && store.apply({ op: "updateSlide", id: s.id, props: { notes: notes || null } })} />
      </label>
      <ThemeEditor store={store} theme={theme} families={families} />
      <p className="hint">Click an object to edit it. Shift-click or drag a marquee to select several.</p>
    </aside>
  );
}

/** Tables: cells as text, header, look, and the CSV file the data comes from. */
function TableInspector({ store, o, theme }: { store: EditorStore; o: Extract<SlideObject, { type: "table" }>; theme: Theme }) {
  const update = (props: OpProps) => store.apply({ op: "updateObject", slide: store.slideId, id: o.id, props });
  const [cells, setCells] = useState(() => toCsv(o.rows));
  useEffect(() => setCells(toCsv(o.rows)), [o.rows]);
  const linkCsv = async (f: File) => {
    const src = await addAssetFile(store, f);
    update({ source: src, rows: parseCsv(await f.text()) });
  };
  return (
    <>
      <ColorField label="Header colour" value={o.fill ?? "theme.accent"} theme={theme} allowNone={false} onChange={(v) => update({ fill: v === "theme.accent" ? null : v })} />
      <ColorField label="Text colour" value={o.textColor ?? "theme.fg"} theme={theme} allowNone={false} onChange={(v) => update({ textColor: v === "theme.fg" ? null : v })} />
      <div className="grid2">
        <Field label="Text size" value={o.fontSize ?? 28} onCommit={(v) => Number(v) > 0 && update({ fontSize: Number(v) })} />
        <Field label="Corner radius" value={o.radius ?? 0} onCommit={(v) => update({ radius: Number(v) || null })} />
      </div>
      <label className="check">
        <input type="checkbox" checked={o.header !== false} onChange={(e) => update({ header: e.target.checked ? null : false })} /> First row is a header
      </label>
      <label className="field">
        <span>Cells (one row per line, commas between cells)</span>
        <textarea rows={6} value={cells} spellCheck={false} onChange={(e) => setCells(e.target.value)} onBlur={() => cells !== toCsv(o.rows) && update({ rows: parseCsv(cells, ",") })} data-testid="table-cells" />
      </label>
      <div className="field">
        <span>Data from a CSV file</span>
        {o.source && (
          <p className="hint">
            Linked to <code>{o.source.split("/").pop()}</code>. The numbers live in the deck too, so it presents offline; the table updates when the file is replaced and the deck is opened.
          </p>
        )}
        <div className="row tight">
          <label className="asset-button">
            {o.source ? "Replace CSV…" : "Load CSV…"}
            <input type="file" accept=".csv,.tsv,.txt,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void linkCsv(f); }} data-testid="table-csv" />
          </label>
          {o.source && <button onClick={() => (refreshTables(store, { slide: store.slideId, id: o.id }) ? undefined : store.showNotice("Already matches the CSV file."))}>Refresh</button>}
          {o.source && <button onClick={() => update({ source: null })} title="Keep the numbers, forget the file">Unlink</button>}
        </div>
      </div>
    </>
  );
}

/** Moving background: soft shapes drifting behind the objects while presenting. */
function AmbientFields({ store, theme }: { store: EditorStore; theme: Theme }) {
  const s = store.slide;
  const a = s.ambient;
  const set = (patch: Partial<NonNullable<typeof a>> | null) => store.apply({ op: "updateSlide", id: s.id, props: { ambient: patch === null ? null : { type: "drift", ...a, ...patch } } });
  return (
    <div className="field">
      <label className="check">
        <input type="checkbox" checked={!!a} onChange={(e) => set(e.target.checked ? {} : null)} data-testid="prop-ambient" /> Moving background
      </label>
      {a && (
        <>
          <ColorField label="Shapes colour" value={a.color ?? "theme.accent"} theme={theme} allowNone={false} onChange={(c) => set({ color: c === "theme.accent" ? undefined : (c ?? undefined) })} />
          <div className="grid2">
            <Field label="Shapes (1–40)" value={a.count ?? 12} onCommit={(v) => set({ count: Math.max(1, Math.min(40, Math.round(Number(v)) || 12)) })} />
            <Field label="Speed" value={a.speed ?? 1} step={0.1} onCommit={(v) => set({ speed: Number(v) > 0 ? Number(v) : 1 })} />
          </div>
          <p className="hint">Moves when presenting; shown still here.</p>
        </>
      )}
    </div>
  );
}

/** Sound that plays while the slide is shown (continues into the next slide if it uses the same file). */
function SoundFields({ store }: { store: EditorStore }) {
  const s = store.slide;
  const snd = s.sound;
  const set = (patch: Partial<NonNullable<typeof snd>> | null) =>
    store.apply({ op: "updateSlide", id: s.id, props: { sound: patch === null ? null : ({ ...snd, ...patch } as NonNullable<typeof snd>) } });
  return (
    <div className="field">
      <span>Sound</span>
      {snd ? (
        <>
          <code className="sound-src" title={snd.src}>
            {snd.src.split("/").pop()}
          </code>
          <div className="row tight">
            <label className="check">
              <input type="checkbox" checked={!!snd.loop} onChange={(e) => set({ loop: e.target.checked || undefined })} /> Loop
            </label>
            <Field label="Volume" value={snd.volume ?? 1} step={0.1} onCommit={(v) => set({ volume: Math.max(0, Math.min(1, Number(v))) })} />
            <button onClick={() => set(null)}>Remove</button>
          </div>
        </>
      ) : (
        <AssetButton store={store} label="Add sound…" accept="audio/*" onAsset={(src) => set({ src })} />
      )}
    </div>
  );
}

/**
 * Tree navigation, in one place: how the deck presents, where this slide sits in the map, and
 * where each arrow key leads from here when presenting (click one to go there). A deck with no
 * sub-slides presents in a straight line, as before.
 */
function NavigationFields({ store }: { store: EditorStore }) {
  const deck = store.doc.deck();
  const slides = deck.slides;
  const i = slides.findIndex((s) => s.id === store.slideId);
  const s = slides[i];
  const tree = buildTree(slides, deck.size);
  if (deck.navigation) tree.active = deck.navigation === "tree";
  const name = (j: number) => `${j + 1} · ${slideTitle(slides, j, 26)}`;
  const go = (j: number | null) => j !== null && store.setSlide(slides[j].id);
  const e = exits(tree, i);
  const kids = tree.children[i];
  const role =
    i === tree.agenda && kids.length
      ? `Agenda, with ${kids.length} topic${kids.length > 1 ? "s" : ""} under it`
      : tree.parent[i] < 0
        ? kids.length
          ? `Top level, ${kids.length} slide${kids.length > 1 ? "s" : ""} under it`
          : "Top level"
        : `Under ${name(tree.parent[i])}${kids.length ? `, ${kids.length} under it` : ""}`;
  const cell = (dir: string, arrow: string, to: number | null, note?: string) => (
    <button className={`compass-cell ${dir}`} disabled={to === null} onClick={() => go(to)} title={to === null ? "Nowhere to go" : `Go to ${name(to)}`} data-testid={`exit-${dir}`}>
      <span className="arrow">{arrow}</span>
      <span className="to">{to === null ? "—" : slideTitle(slides, to, 18)}</span>
      {note && to !== null && <span className="note">{note}</span>}
    </button>
  );
  return (
    <section className="nav-section" data-testid="nav-section">
      <h4>Navigation</h4>
      <label className="field">
        <span>When presenting</span>
        <select
          value={deck.navigation ?? ""}
          onChange={(ev) => store.apply({ op: "setNavigation", navigation: (ev.target.value || null) as "classic" | "tree" | null })}
          data-testid="deck-navigation"
          title="Classic: one slide after another. Tree: a map of topics (indent slides to build it), arrows to move, A for the agenda."
        >
          <option value="">Automatic</option>
          <option value="classic">Classic: one after another</option>
          <option value="tree">Tree: a map of topics</option>
        </select>
      </label>
      <label className="field">
        <span>Sits under</span>
        <select value={s.parent ?? ""} onChange={(ev) => store.apply({ op: "updateSlide", id: s.id, props: { parent: ev.target.value || null } })} data-testid="prop-parent">
          <option value="">Nothing (top level)</option>
          {slides.slice(0, i).map((p, j) => (
            <option key={p.id} value={p.id}>
              {"\u2003".repeat(Math.min(tree.depth[j], 4))}
              {name(j)}
            </option>
          ))}
        </select>
      </label>
      <div className="row tight">
        <button onClick={() => cmd.indentSlide(store, -1)} disabled={tree.parent[i] < 0} title="Move this slide up a level">
          ← Out a level
        </button>
        <button onClick={() => cmd.indentSlide(store, 1)} disabled={i === 0} title="Put this slide under the slide above it">
          Under previous →
        </button>
      </div>
      <label className="check" title="When presenting, the A key flies back to this slide">
        <input
          type="checkbox"
          checked={!!s.agenda}
          onChange={(ev) => {
            // Only one agenda: clear it elsewhere in the same undo step.
            const ops: Op[] = slides.filter((x) => x.agenda && x.id !== s.id).map((x) => ({ op: "updateSlide", id: x.id, props: { agenda: null } }) as Op);
            ops.push({ op: "updateSlide", id: s.id, props: { agenda: ev.target.checked || null } });
            store.apply(ops);
          }}
          data-testid="prop-agenda"
        />
        Agenda (the A key returns here)
      </label>
      {tree.active ? (
        <>
          <p className="nav-role" data-testid="nav-role">
            {role}
          </p>
          <div className="field">
            <span>From this slide, when presenting</span>
            <div className="compass" data-testid="nav-compass">
              {cell("up", "↑", e.up)}
              {cell("left", "←", e.left, e.leftInOrder ? "previous" : undefined)}
              <div className="compass-here" title={name(i)}>
                {i + 1}
              </div>
              {cell("right", "→", e.right, e.rightInOrder ? "next" : undefined)}
              {cell("down", "↓", e.down, kids.length > 1 ? `1 of ${kids.length}` : undefined)}
            </div>
          </div>
          <p className="hint">
            A: {i === tree.agenda ? "this slide" : name(tree.agenda)}. {kids.length > 1 ? `Keys 1–${Math.min(9, kids.length)} jump to the slides under this one. ` : ""}Space and clicks go through every slide in list order.
          </p>
        </>
      ) : (
        <p className="hint">This deck presents one slide after another. To make a map of topics, put slides under others (→ in the slide list); the presenter then moves with the arrow keys.</p>
      )}
    </section>
  );
}

/**
 * Edits the deck's theme: every object that uses theme.x follows. One setTheme op per change, so each
 * is one undo step; the core refuses removing a colour or font that's still in use.
 */
function ThemeEditor({ store, theme, families }: { store: EditorStore; theme: Theme; families: string[] }) {
  const set = (next: Theme) => store.apply({ op: "setTheme", theme: next });
  const setColor = (name: string, hex: string) => set({ ...theme, colors: { ...theme.colors, [name]: hex } });
  const removeColor = (name: string) => {
    set({ ...theme, colors: Object.fromEntries(Object.entries(theme.colors).filter(([k]) => k !== name)) });
  };
  const addColor = () => {
    const name = window.prompt("Name for the new theme colour (letters, digits, - or _)", "")?.trim();
    if (!name) return;
    if (theme.colors[name]) return store.showError(`theme.${name} already exists.`);
    setColor(name, "#888888");
  };
  const fontOptions = (current: string) => [...new Set([current, ...families])].sort();
  return (
    <details className="theme-editor" data-testid="theme-editor">
      <summary>Theme (whole deck)</summary>
      <label className="field">
        <span>Ready-made themes</span>
        <select
          value=""
          onChange={(e) => {
            const p = THEME_PRESETS[Number(e.target.value)];
            if (p) set(withPreset(theme, p));
          }}
          data-testid="theme-preset"
        >
          <option value="">Choose a theme…</option>
          <optgroup label="Dark">
            {THEME_PRESETS.map((p, i) => p.dark && <option key={p.name} value={i}>{p.name}</option>)}
          </optgroup>
          <optgroup label="Light">
            {THEME_PRESETS.map((p, i) => !p.dark && <option key={p.name} value={i}>{p.name}</option>)}
          </optgroup>
        </select>
      </label>
      <div className="field">
        <span>Colours</span>
        {Object.entries(theme.colors).map(([name, hex]) => (
          <div key={name} className="theme-row">
            <input type="color" value={hex.slice(0, 7)} onChange={(e) => setColor(name, e.target.value)} title={`Pick theme.${name}`} data-testid={`theme-color-${name}`} />
            <code className="theme-name">{name}</code>
            <Field label="" type="text" value={hex} onCommit={(v) => setColor(name, v.trim())} />
            {name !== "bg" && name !== "fg" && (
              <button className="toggle" title={`Remove theme.${name} (only if nothing uses it)`} onClick={() => removeColor(name)}>
                ×
              </button>
            )}
          </div>
        ))}
        <button onClick={addColor} data-testid="theme-add-color">
          + Colour
        </button>
      </div>
      <div className="field">
        <span>Fonts</span>
        {Object.entries(theme.fonts).map(([role, family]) => (
          <label key={role} className="theme-row">
            <code className="theme-name">{role}</code>
            <select value={family} onChange={(e) => set({ ...theme, fonts: { ...theme.fonts, [role]: e.target.value } })} data-testid={`theme-font-${role}`}>
              {fontOptions(family).map((f) => (
                <option key={f} value={f}>
                  {f}
                  {families.includes(f) ? "" : " (not installed)"}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </details>
  );
}

/** Picks a file and stores it as a deck asset. */
function AssetButton({ label, accept, onAsset, store }: { label: string; accept: string; onAsset: (path: string) => void; store: EditorStore }) {
  return (
    <label className="asset-button">
      {label}
      <input
        type="file"
        accept={accept}
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onAsset(await addAssetFile(store, f));
        }}
      />
    </label>
  );
}

function MediaInspector({ store, o }: { store: EditorStore; o: Extract<SlideObject, { type: "image" | "video" | "embed" }> }) {
  const update = (props: OpProps) => store.apply({ op: "updateObject", slide: store.slideId, id: o.id, props });
  if (o.type === "image") {
    const crop = o.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const setCrop = (k: "x" | "y" | "w" | "h") => (v: string) => update({ crop: { ...crop, [k]: Number(v) } });
    const img = store.images.get(o.src);
    // Make the box match the cropped image's aspect, keeping its width.
    const fit = () => img && update({ h: Math.round((o.w * crop.h * img.height()) / (crop.w * img.width())) });
    return (
      <div className="media-props">
        <Field label="Source" type="text" value={o.src} onCommit={(src) => update({ src })} />
        <AssetButton store={store} label="Replace image…" accept="image/*" onAsset={(src) => update({ src })} />
        <div className="field">
          <span>Crop (fractions of the image)</span>
        </div>
        <div className="grid2">
          <Field label="Left" value={crop.x} step={0.01} onCommit={setCrop("x")} testId="crop-x" />
          <Field label="Top" value={crop.y} step={0.01} onCommit={setCrop("y")} testId="crop-y" />
          <Field label="Width" value={crop.w} step={0.01} onCommit={setCrop("w")} testId="crop-w" />
          <Field label="Height" value={crop.h} step={0.01} onCommit={setCrop("h")} testId="crop-h" />
        </div>
        <div className="row">
          <button onClick={() => update({ crop: null })} disabled={!o.crop}>Reset crop</button>
          <button onClick={fit} disabled={!img} title="Set the height to match the image's aspect ratio">Fit box to image</button>
        </div>
        <Field label="Corner radius" value={o.radius ?? 0} onCommit={(v) => update({ radius: Number(v) || null })} />
      </div>
    );
  }
  if (o.type === "video") {
    const flag = (k: "autoplay" | "loop" | "muted") => (
      <label>
        <input type="checkbox" checked={!!o[k]} onChange={(e) => update({ [k]: e.target.checked || null })} /> {k}
      </label>
    );
    return (
      <div className="media-props">
        <Field label="Source" type="text" value={o.src} onCommit={(src) => update({ src })} />
        <Field label="Poster" type="text" value={o.poster ?? ""} onCommit={(p) => update({ poster: p || null })} />
        <AssetButton store={store} label="Choose poster…" accept="image/*" onAsset={(poster) => update({ poster })} />
        <div className="checks">
          {flag("autoplay")}
          {flag("loop")}
          {flag("muted")}
        </div>
        <p className="hint">Videos play in the presenter. Browsers only autoplay muted videos without a click.</p>
      </div>
    );
  }
  return (
    <div className="media-props">
      <Field label="URL" type="text" value={o.url} onCommit={(url) => update({ url })} testId="prop-url" />
      <Field label="Fallback image" type="text" value={o.fallbackImage ?? ""} onCommit={(f) => update({ fallbackImage: f || null })} />
      <AssetButton store={store} label="Choose fallback image…" accept="image/*" onAsset={(fallbackImage) => update({ fallbackImage })} />
      <p className="hint">Live in the presenter. Pages that refuse to be framed, or can't be reached, show the fallback image and a link.</p>
    </div>
  );
}
