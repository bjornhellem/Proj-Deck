// The GitHub settings page, the "open from GitHub" list and "save to GitHub".
import { useEffect, useState } from "react";
import { type GitHubConfig, serverInfo, lastChange, listDecks, loadConfig, normalise, openDeck, type RemoteDeck, remoteOf, saveConfig, saveDeck, testConnection } from "./github";
import type { EditorStore } from "./store";

export type GitHubMode = "settings" | "open" | "save";

const EMPTY: GitHubConfig = { owner: "", repo: "", branch: "main", folder: "presentations", templates: "templates", token: "", remember: true };

export function GitHubDialog({ store, mode, onClose, onMode }: { store: EditorStore; mode: GitHubMode; onClose: () => void; onMode: (m: GitHubMode) => void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" data-testid={`github-${mode}`}>
        {mode === "settings" ? <Settings onDone={onClose} /> : mode === "open" ? <OpenList store={store} onDone={onClose} onSettings={() => onMode("settings")} /> : <SaveForm store={store} onDone={onClose} onSettings={() => onMode("settings")} />}
      </div>
    </div>
  );
}

function Settings({ onDone }: { onDone: () => void }) {
  const [cfg, setCfg] = useState<GitHubConfig>(() => loadConfig() ?? EMPTY);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<GitHubConfig>) => (setCfg({ ...cfg, ...patch }), setStatus(null));
  const complete = cfg.owner.trim() && cfg.repo.trim() && cfg.token.trim();
  const test = async () => {
    setBusy(true);
    try {
      setStatus({ ok: true, text: await testConnection(normalise(cfg)) });
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  };
  const field = (label: string, key: "owner" | "repo" | "branch" | "folder" | "templates", placeholder: string) => (
    <label className="field">
      <span>{label}</span>
      <input value={cfg[key] ?? ""} placeholder={placeholder} onChange={(e) => set({ [key]: e.target.value })} data-testid={`gh-${key}`} spellCheck={false} />
    </label>
  );
  return (
    <>
      <h3>GitHub storage</h3>
      <p className="hint">Presentations are saved to this repository as plain files, one folder per deck (deck.json plus an assets folder), so Git can show what changed. Each save is one commit.</p>
      <div className="grid2">
        {field("Owner (user or organisation)", "owner", "octocat")}
        {field("Repository", "repo", "presentations")}
        {field("Branch", "branch", "main")}
        {field("Folder in the repo", "folder", "presentations (empty = root)")}
        {field("Templates folder", "templates", "templates")}
      </div>
      <label className="field">
        <span>Access token</span>
        <input type="password" value={cfg.token} autoComplete="off" onChange={(e) => set({ token: e.target.value })} data-testid="gh-token" />
      </label>
      <p className="hint">
        Create a fine-grained personal access token on GitHub (Settings → Developer settings) limited to this one repository, with <b>Contents: read and write</b>. It's stored only in this browser and sent only to api.github.com.
      </p>
      <label className="check">
        <input type="checkbox" checked={cfg.remember} onChange={(e) => set({ remember: e.target.checked })} /> Remember on this computer (otherwise until this tab closes)
      </label>
      {status && (
        <p className={`status ${status.ok ? "ok" : "bad"}`} data-testid="gh-status">
          {status.text}
        </p>
      )}
      <div className="row modal-actions">
        <button onClick={test} disabled={!complete || busy} data-testid="gh-test">
          {busy ? "Testing…" : "Test connection"}
        </button>
        <button
          onClick={() => {
            saveConfig(null);
            setCfg(EMPTY);
            setStatus({ ok: true, text: "Disconnected: settings and token removed from this browser." });
          }}
        >
          Disconnect
        </button>
        <span className="spacer" />
        <button onClick={onDone}>Cancel</button>
        <button
          className="primary"
          disabled={!complete}
          onClick={() => {
            saveConfig(normalise(cfg));
            onDone();
          }}
          data-testid="gh-save-settings"
        >
          Save settings
        </button>
      </div>
    </>
  );
}

function NotSetUp({ onSettings, onDone }: { onSettings: () => void; onDone: () => void }) {
  return (
    <>
      <h3>GitHub storage isn't set up</h3>
      <p className="hint">Choose a repository and folder, and add an access token, first.</p>
      <div className="row modal-actions">
        <span className="spacer" />
        <button onClick={onDone}>Cancel</button>
        <button className="primary" onClick={onSettings}>
          Set up GitHub…
        </button>
      </div>
    </>
  );
}

function OpenList({ store, onDone, onSettings }: { store: EditorStore; onDone: () => void; onSettings: () => void }) {
  const cfg = loadConfig();
  const [decks, setDecks] = useState<RemoteDeck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Who changed each deck last, filled in as the answers arrive.
  const [changes, setChanges] = useState<Record<string, { name: string; date: string }>>({});
  useEffect(() => {
    if (cfg)
      listDecks(cfg).then(
        (list) => {
          setDecks(list);
          for (const d of list.slice(0, 50)) void lastChange(cfg, d).then((c) => c && setChanges((m) => ({ ...m, [d.path]: c })));
        },
        (e) => setError(e instanceof Error ? e.message : String(e)),
      );
  }, []);
  if (!cfg) return <NotSetUp onSettings={onSettings} onDone={onDone} />;
  const open = async (d: RemoteDeck) => {
    if (store.dirty && !window.confirm("Discard unsaved changes to the current deck?")) return;
    setBusy(true);
    if (await openDeck(store, cfg, d)) onDone();
    setBusy(false);
  };
  return (
    <>
      <h3>Open from GitHub</h3>
      <p className="hint">
        {cfg.owner}/{cfg.repo} · {cfg.branch} · /{cfg.folder}
      </p>
      {error && <p className="status bad">{error}</p>}
      {!decks && !error && <p className="hint">Loading…</p>}
      {decks && !decks.length && <p className="hint">No presentations in this folder yet. Save one with “Save to GitHub”.</p>}
      {decks && decks.length > 0 && (
        <ul className="deck-list" data-testid="gh-deck-list">
          {decks.map((d) => (
            <li key={d.path}>
              <button disabled={busy} onClick={() => void open(d)} title={d.path}>
                {d.name}
                {changes[d.path] && (
                  <small className="last-change">
                    {changes[d.path].name} · {new Date(changes[d.path].date).toLocaleString()}
                  </small>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="row modal-actions">
        {!serverInfo() && <button onClick={onSettings}>Settings…</button>}
        <span className="spacer" />
        <button onClick={onDone}>Close</button>
      </div>
    </>
  );
}

function SaveForm({ store, onDone, onSettings }: { store: EditorStore; onDone: () => void; onSettings: () => void }) {
  const cfg = loadConfig();
  const remote = remoteOf(store);
  const [name, setName] = useState(() => remote?.name ?? store.fileName.replace(/\s*\(GitHub\)$/, "").replace(/(\.deck)?(\.json|\.deck)$/i, ""));
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [template, setTemplate] = useState(false);
  if (!cfg && !remote) return <NotSetUp onSettings={onSettings} onDone={onDone} />;
  const go = async () => {
    setBusy(true);
    if (await saveDeck(store, cfg, name.trim() || "deck", message.trim() || undefined, { template })) onDone();
    setBusy(false);
  };
  const asNew = !remote || template;
  return (
    <>
      <h3>Save to GitHub</h3>
      <p className="hint">
        {template
          ? `Saves a copy as a template in ${cfg?.templates ?? "templates"}/<name>, for everyone to start new presentations from.`
          : remote
            ? `Saves back to ${remote.where}.`
            : `Saves to ${cfg!.owner}/${cfg!.repo}/${cfg!.folder ? cfg!.folder + "/" : ""}<name>/deck.json, with its media in an assets folder.`}
      </p>
      {cfg && (
        <label className="check">
          <input type="checkbox" checked={template} onChange={(e) => setTemplate(e.target.checked)} data-testid="gh-as-template" /> Save as a template
        </label>
      )}
      {asNew && (
        <label className="field">
          <span>Presentation name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} data-testid="gh-name" autoFocus />
        </label>
      )}
      <label className="field">
        <span>Commit message (optional)</span>
        <input value={message} placeholder={remote ? `Update presentation ${remote.name}` : `Add presentation ${name}`} onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void go()} />
      </label>
      <div className="row modal-actions">
        {!serverInfo() && <button onClick={onSettings}>Settings…</button>}
        <span className="spacer" />
        <button onClick={onDone}>Cancel</button>
        <button className="primary" disabled={busy || !name.trim()} onClick={() => void go()} data-testid="gh-commit">
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </>
  );
}
