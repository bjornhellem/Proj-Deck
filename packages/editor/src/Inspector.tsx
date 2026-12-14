import { useEffect, useState } from "react";
import type { Easing, Op, Paragraph, Props as OpProps, Run, SlideObject, Theme } from "@deck/core-wasm";
import { addAssetFile } from "./media";
import type { EditorStore } from "./store";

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
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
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

export function Inspector({ store }: { store: EditorStore }) {
  const sel = store.selectedObjects;
  const theme = store.doc.deck().theme;
  if (sel.length === 1) return <ObjectInspector store={store} o={sel[0]} theme={theme} />;
  if (sel.length > 1)
    return (
      <aside className="inspector" data-testid="inspector">
        <h3>{sel.length} objects</h3>
        <p className="hint">Drag to move together. Ctrl/Cmd+G groups them.</p>
      </aside>
    );
  return <SlideInspector store={store} theme={theme} />;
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
      {o.type === "text" && <TextInspector store={store} id={o.id} text={o.text} theme={theme} />}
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

/** M1 text editing: plain text, one style for the whole box (from its first run). */
function TextInspector({ store, id, text, theme }: { store: EditorStore; id: string; text: Paragraph[]; theme: Theme }) {
  const first: Run = text[0]?.runs[0] ?? { text: "" };
  const { text: _, ...style } = first;
  const align = text[0]?.align;
  const plain = text.map((p) => p.runs.map((r) => r.text).join("")).join("\n");
  const set = (lines: string, s: Omit<Run, "text"> = style, a = align) =>
    store.apply({
      op: "setText",
      slide: store.slideId,
      id,
      text: lines.split("\n").map((line) => ({ ...(a ? { align: a } : {}), runs: [{ ...s, text: line }] })),
    } as Op);
  const [draft, setDraft] = useState(plain);
  useEffect(() => setDraft(plain), [plain]);
  return (
    <div className="text-props">
      <label className="field">
        <span>Text</span>
        <textarea data-testid="prop-text" value={draft} rows={4} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== plain && set(draft)} />
      </label>
      <div className="grid2">
        <Field label="Size" value={first.size ?? 32} onCommit={(v) => set(plain, { ...style, size: Number(v) })} />
        <label className="field">
          <span>Weight</span>
          <select value={first.weight ?? 400} onChange={(e) => set(plain, { ...style, weight: Number(e.target.value) })}>
            {WEIGHTS.map((w) => (
              <option key={w}>{w}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Font</span>
          <select value={first.font ?? "theme.body"} onChange={(e) => set(plain, { ...style, font: e.target.value })}>
            {Object.keys(theme.fonts).map((k) => (
              <option key={k} value={`theme.${k}`}>
                {k} ({theme.fonts[k]})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Align</span>
          <select value={align ?? "left"} onChange={(e) => set(plain, style, e.target.value as Paragraph["align"])}>
            {["left", "center", "right", "justify"].map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
      </div>
      <ColorField label="Colour" value={first.color} theme={theme} allowNone={false} onChange={(c) => set(plain, { ...style, color: c ?? undefined })} />
    </div>
  );
}

function SlideInspector({ store, theme }: { store: EditorStore; theme: Theme }) {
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
      <label className="field">
        <span>Speaker notes</span>
        <textarea rows={6} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (s.notes ?? "") && store.apply({ op: "updateSlide", id: s.id, props: { notes: notes || null } })} />
      </label>
      <p className="hint">Click an object to edit it. Shift-click or drag a marquee to select several.</p>
    </aside>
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
