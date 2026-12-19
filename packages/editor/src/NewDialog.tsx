// New presentation: pick a layout and a ready-made theme, start from a company template in the
// GitHub templates folder, or from a template file.
import { useEffect, useState } from "react";
import { DeckDocument } from "@deck/core-wasm";
import { Assets } from "@deck/renderer";
import { listDecks, loadConfig, openDeck, type RemoteDeck } from "./github";
import { loadBytes } from "./fileio";
import { LAYOUTS, newDeck, THEME_PRESETS, type Layout } from "./themes";
import type { EditorStore } from "./store";

export function NewDialog({ store, onClose }: { store: EditorStore; onClose: () => void }) {
  const [layout, setLayout] = useState<Layout>("classic");
  const [theme, setTheme] = useState(0);
  const cfg = loadConfig();
  const [templates, setTemplates] = useState<RemoteDeck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (cfg) listDecks(cfg, cfg.templates ?? "templates").then(setTemplates, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  const okToReplace = () => !store.dirty || window.confirm("Discard unsaved changes to the current deck?");
  const create = () => {
    if (!okToReplace()) return;
    store.load(DeckDocument.load(newDeck(layout, THEME_PRESETS[theme].theme)), "Untitled.deck.json", null, new Assets());
    onClose();
  };
  const fromGitHub = async (d: RemoteDeck) => {
    if (!okToReplace()) return;
    if (cfg && (await openDeck(store, cfg, d, { template: true }))) onClose();
  };
  const fromFile = async (f: File) => {
    if (!okToReplace()) return;
    // Opened as a new, untitled deck: saving never overwrites the template.
    if (await loadBytes(store, new Uint8Array(await f.arrayBuffer()), f.name)) {
      store.fileName = "Untitled.deck.json";
      store.fileHandle = null;
      store.emit();
      onClose();
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide" role="dialog" aria-modal="true" data-testid="new-dialog">
        <h3>New presentation</h3>
        <div className="field">
          <span>Layout</span>
          <div className="choice-row">
            {LAYOUTS.map((l) => (
              <button key={l.id} className={`choice ${layout === l.id ? "on" : ""}`} onClick={() => setLayout(l.id)} title={l.hint} data-testid={`layout-${l.id}`}>
                <b>{l.name}</b>
                <small>{l.hint}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span>Theme</span>
          <div className="theme-grid">
            {THEME_PRESETS.map((p, i) => (
              <button key={p.name} className={`theme-card ${theme === i ? "on" : ""}`} style={{ background: p.theme.colors.bg, color: p.theme.colors.fg }} onClick={() => setTheme(i)} data-testid={`preset-${i}`}>
                <span className="theme-accent" style={{ background: p.theme.colors.accent }} />
                {p.name}
              </button>
            ))}
          </div>
        </div>
        <div className="row modal-actions">
          <label className="asset-button">
            Open a template file…
            <input type="file" accept=".json,.deck,.html" hidden onChange={(e) => e.target.files?.[0] && void fromFile(e.target.files[0])} />
          </label>
          <span className="spacer" />
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={create} data-testid="new-create">
            Create
          </button>
        </div>
        {cfg && (
          <div className="field templates">
            <span>
              Company templates ({cfg.owner}/{cfg.repo}/{cfg.templates ?? "templates"})
            </span>
            {error && <p className="status bad">{error}</p>}
            {!templates && !error && <p className="hint">Loading…</p>}
            {templates && !templates.length && <p className="hint">None yet. Make one by saving a deck with “Save to GitHub” → “Save as a template”.</p>}
            {templates && templates.length > 0 && (
              <ul className="deck-list">
                {templates.map((d) => (
                  <li key={d.path}>
                    <button onClick={() => void fromGitHub(d)}>{d.name}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
