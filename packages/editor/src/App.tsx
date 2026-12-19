import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CanvasKit, Fonts } from "@deck/renderer";
import { CanvasView } from "./CanvasView";
import { Inspector } from "./Inspector";
import { ErrorBoundary } from "./ErrorBoundary";
import { Presenter } from "./Presenter";
import { openSpeakerWindow } from "./SpeakerView";
import { SlideList } from "./SlideList";
import { insertEmbed, insertFiles } from "./media";
import { previewSlide } from "./preview";
import type { Interaction } from "./interaction";
import { openFile, openWithPicker, save } from "./fileio";
import { GitHubDialog, type GitHubMode } from "./GitHubDialog";
import { NewDialog } from "./NewDialog";
import { Menu } from "./Menu";
import { detectServer, remoteOf, type ServerInfo } from "./github";
import { AccountDialog, SignIn } from "./SignIn";
import { exportHtml } from "./htmlexport";
import { findRecoverable, recover, remove, type Recoverable } from "./autosave";
import { refreshTables } from "./csv";
import * as cmd from "./commands";
import type { EditorStore } from "./store";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";

export function App({ store, ck, fonts }: { store: EditorStore; ck: CanvasKit; fonts: Fonts }) {
  useSyncExternalStore(store.subscribe, store.getVersion);
  const interaction = useRef<Interaction | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const mediaInput = useRef<HTMLInputElement>(null);
  const [presenting, setPresenting] = useState(false);
  const [github, setGitHub] = useState<GitHubMode | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  // On the company server: who's signed in (null = show sign-in), or undefined when not on a server.
  const [user, setUser] = useState<ServerInfo["user"] | undefined>(undefined);
  const [account, setAccount] = useState(false);
  useEffect(() => {
    void detectServer().then((s) => s && setUser(s.user));
    const expired = () => setUser(null);
    window.addEventListener("proj-deck:signin", expired);
    return () => window.removeEventListener("proj-deck:signin", expired);
  }, []);
  // Unsaved work left by a tab that crashed or was closed, offered one at a time.
  const [recoverable, setRecoverable] = useState<Recoverable[]>([]);
  useEffect(() => void findRecoverable().then(setRecoverable), []);
  const nextRecoverable = () => setRecoverable((r) => r.slice(1));
  // Opening a deck: tables linked to a CSV file in the deck pick up its latest data.
  const openedDoc = store.doc;
  useEffect(() => {
    const n = refreshTables(store);
    if (n) store.showNotice(`Updated ${n} table${n > 1 ? "s" : ""} from ${n > 1 ? "their" : "its"} CSV file.`);
  }, [store, openedDoc]);
  // The speaker window must be opened by the click itself, or the browser blocks it.
  const [speakerWindow, setSpeakerWindow] = useState<Window | null>(null);
  const present = useCallback(
    (withNotes = false) => {
      setSpeakerWindow(withNotes ? openSpeakerWindow() : null);
      if (withNotes) window.focus();
      store.presenting = true;
      setPresenting(true);
    },
    [store],
  );
  const stopPresenting = useCallback(() => {
    store.presenting = false;
    setPresenting(false);
    store.invalidate();
    store.emit();
  }, [store]);
  const dropMedia = useCallback((files: File[], at: [number, number]) => void insertFiles(store, files, at), [store]);
  const addEmbed = () => {
    const url = window.prompt("Web page to embed (https://…)", "https://");
    if (url) insertEmbed(store, url);
  };

  const open = async () => {
    if (!(await openWithPicker(store))) fileInput.current?.click();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (store.presenting || document.querySelector(".modal")) return; // the presenter or a dialog handles keys
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      const handled = () => e.preventDefault();
      if (k === "escape") {
        if (!interaction.current?.cancel()) store.select([]);
        return handled();
      }
      if (interaction.current?.active) return; // no edits mid-gesture
      if (mod && k === "z") return handled(), e.shiftKey ? store.redo() : store.undo();
      if (mod && k === "y") return handled(), store.redo();
      if (mod && k === "s") return handled(), void save(store, e.shiftKey);
      if (mod && k === "o") return handled(), void open();
      if (mod && k === "a") return handled(), cmd.selectAll(store);
      if (k === "f5" || (mod && k === "enter")) return handled(), present();
      if (mod && k === "d") return handled(), cmd.duplicateSelection(store);
      if (mod && k === "g") return handled(), e.shiftKey ? cmd.ungroup(store) : cmd.group(store);
      if (k === "delete" || k === "backspace") return handled(), cmd.deleteSelection(store);
      if (k === "enter" && !mod && store.selectedObjects.length === 1 && store.selectedObjects[0].type === "text") return handled(), store.startTextEdit(store.selection[0]);
      if (k === "]") return handled(), cmd.reorder(store, mod ? Infinity : 1);
      if (k === "[") return handled(), cmd.reorder(store, mod ? -Infinity : -1);
      const step = e.shiftKey ? 10 : 1;
      if (k.startsWith("arrow") && store.selection.length) {
        handled();
        const [dx, dy] = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] }[k] ?? [0, 0];
        return cmd.nudge(store, dx, dy);
      }
      if (k === "pagedown" || (k === "arrowdown" && !store.selection.length)) return handled(), cmd.gotoSlide(store, 1);
      if (k === "pageup" || (k === "arrowup" && !store.selection.length)) return handled(), cmd.gotoSlide(store, -1);
    };
    window.addEventListener("keydown", onKey);
    // Clipboard: the browser's copy/cut/paste events give access to the system clipboard.
    const inField = (e: Event) => !!(e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]");
    const onCopy = (e: ClipboardEvent, cut: boolean) => {
      if (store.presenting || inField(e) || interaction.current?.active) return;
      const text = cut ? cmd.cutSelection(store) : cmd.copySelection(store);
      if (text === null) return;
      e.clipboardData?.setData("text/plain", text);
      e.preventDefault();
    };
    const copy = (e: ClipboardEvent) => onCopy(e, false);
    const cut = (e: ClipboardEvent) => onCopy(e, true);
    const pasteEv = (e: ClipboardEvent) => {
      if (store.presenting || inField(e) || interaction.current?.active) return;
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => /^(image|video)\//.test(f.type));
      e.preventDefault();
      if (files.length) return void insertFiles(store, files);
      cmd.paste(store, e.clipboardData?.getData("text/plain") ?? null);
    };
    document.addEventListener("copy", copy);
    document.addEventListener("cut", cut);
    document.addEventListener("paste", pasteEv);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (store.dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    // Drop a deck.json anywhere to open it.
    const over = (e: DragEvent) => e.dataTransfer?.types.includes("Files") && e.preventDefault();
    const dropFile = (e: DragEvent) => {
      const f = e.dataTransfer?.files[0];
      if (!f) return;
      e.preventDefault();
      if (/^(image|video)\//.test(f.type)) void insertFiles(store, [...e.dataTransfer!.files]);
      else void openFile(store, f);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", dropFile);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("copy", copy);
      document.removeEventListener("cut", cut);
      document.removeEventListener("paste", pasteEv);
      window.removeEventListener("beforeunload", beforeUnload);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", dropFile);
    };
  }, [store, present]);

  const sel = store.selectedObjects;
  return (
    <div className={`app ${presenting ? "presenting" : ""}`}>
      <header className="toolbar">
        <div className="group">
          <Menu label="File" testId="file-menu">
            <button role="menuitem" onClick={() => setNewOpen(true)} title="New presentation from a layout, theme or template" data-testid="new">New…</button>
            <button role="menuitem" onClick={open} title="Open a deck, an exported .html, or a PowerPoint file to import" data-testid="open">Open…<kbd>{MOD}O</kbd></button>
            <button role="menuitem" onClick={() => save(store)} data-testid="save">Save<kbd>{MOD}S</kbd></button>
            <hr />
            <button role="menuitem" onClick={() => void exportHtml(store)} title="Download as one .html file that plays offline in any browser" data-testid="export-html">Export HTML…</button>
          </Menu>
          <Menu label={user === undefined ? "GitHub" : "Shared"} title="Open or save presentations in the shared repository" testId="gh-menu">
            <button role="menuitem" onClick={() => setGitHub("open")} title="Open a presentation from the shared repository" data-testid="gh-open">{user === undefined ? "Open from GitHub…" : "Open shared…"}</button>
            <button role="menuitem" onClick={() => setGitHub("save")} title={remoteOf(store) ? `Commit to ${remoteOf(store)!.where}` : "Save this presentation to the shared repository"} data-testid="gh-save">{user === undefined ? "Save to GitHub…" : "Save shared…"}</button>
            {user === undefined && (
              <button role="menuitem" onClick={() => setGitHub("settings")} title="Choose the GitHub repository and folder for presentations" data-testid="gh-settings">Repository settings…</button>
            )}
          </Menu>
          {user !== undefined && (
            user && (
              <button onClick={() => setAccount(true)} title={`Signed in as ${user.email}`} data-testid="account-button">
                {user.name}
              </button>
            )
          )}
          <span className="file-name" data-testid="file-name">
            {store.fileName}
            {store.dirty ? " •" : ""}
          </span>
          <input
            ref={fileInput}
            type="file"
            accept=".json,.deck,.html,.pptx,application/json,application/zip,text/html"
            hidden
            data-testid="open-input"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void openFile(store, f);
              e.target.value = "";
            }}
          />
        </div>
        <div className="group">
          <button onClick={() => store.undo()} disabled={!store.doc.canUndo} title={`Undo (${MOD}Z)`} data-testid="undo">Undo</button>
          <button onClick={() => store.redo()} disabled={!store.doc.canRedo} title={`Redo (${isMac ? "⇧⌘Z" : "Ctrl+Shift+Z"})`} data-testid="redo">Redo</button>
        </div>
        <div className="group">
          <Menu label="Object" title="Insert an object on the current slide" testId="object-menu">
            <button role="menuitem" onClick={() => cmd.addShape(store, "text")} data-testid="add-text">Text</button>
            <button role="menuitem" onClick={() => cmd.addShape(store, "table")} title="Insert a table (fill it from a CSV file in the panel)" data-testid="add-table">Table</button>
            <hr />
            <button role="menuitem" onClick={() => cmd.addShape(store, "rect")} data-testid="add-rect">Rectangle</button>
            <button role="menuitem" onClick={() => cmd.addShape(store, "ellipse")} data-testid="add-ellipse">Ellipse</button>
            <button role="menuitem" onClick={() => cmd.addShape(store, "star")} data-testid="add-star">Star</button>
            <button role="menuitem" onClick={() => cmd.addShape(store, "line")} data-testid="add-line">Line</button>
            <button role="menuitem" onClick={() => cmd.addShape(store, "arrow")} data-testid="add-arrow">Arrow</button>
            <hr />
            <button role="menuitem" onClick={() => mediaInput.current?.click()} title="Insert an image or video (or drop files on the canvas)" data-testid="add-media">Image or video…</button>
            <button role="menuitem" onClick={addEmbed} title="Embed a live web page" data-testid="add-embed">Web page…</button>
          </Menu>
          <input
            ref={mediaInput}
            type="file"
            accept="image/*,video/*"
            multiple
            hidden
            data-testid="media-input"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              void insertFiles(store, files);
            }}
          />
        </div>
        <div className="group">
          <button onClick={() => void copyButton(store, false)} disabled={!sel.length} title={`Copy (${MOD}C)`} data-testid="copy">Copy</button>
          <button onClick={() => void pasteButton(store)} title={`Paste (${MOD}V)`} data-testid="paste">Paste</button>
        </div>
        <div className="group">
          <button onClick={() => cmd.reorder(store, 1)} disabled={!sel.length} title="Bring forward (])">Forward</button>
          <button onClick={() => cmd.reorder(store, -1)} disabled={!sel.length} title="Send backward ([)">Backward</button>
          <button onClick={() => cmd.group(store)} disabled={sel.length < 2} title={`Group (${MOD}G)`}>Group</button>
          <button onClick={() => cmd.ungroup(store)} disabled={!sel.some((o) => o.type === "group")} title={`Ungroup (${isMac ? "⇧⌘G" : "Ctrl+Shift+G"})`}>Ungroup</button>
          <button onClick={() => cmd.deleteSelection(store)} disabled={!sel.length} title="Delete (Del)">Delete</button>
        </div>
        <div className="group right">
          <button className="primary" onClick={() => present()} title={`Present from this slide (F5 or ${MOD}Enter)`} data-testid="present">Present</button>
          <button onClick={() => present(true)} title="Present with a speaker view in a second window: notes, next slide and a timer (S while presenting)" data-testid="present-notes">With notes</button>
          <button
            className={`toggle ${store.showMorphs ? "on" : ""}`}
            onClick={() => {
              store.showMorphs = !store.showMorphs;
              store.invalidate();
              store.emit();
            }}
            title="Show objects that morph into the next slide"
            data-testid="toggle-morphs"
          >
            Morphs
          </button>
          <button onClick={() => store.setView(store.view, true)} title="Zoom to fit">Fit</button>
          <span className="zoom">{Math.round(store.view.scale * 100)}%</span>
        </div>
      </header>
      <main className="workspace">
        <ErrorBoundary name="slide list">
          <SlideList store={store} ck={ck} fonts={fonts} />
        </ErrorBoundary>
        <CanvasView store={store} ck={ck} fonts={fonts} interactionRef={interaction} onDropFiles={dropMedia} />
        <ErrorBoundary name="properties panel">
          <Inspector store={store} onPreview={() => previewSlide(store, ck, fonts)} families={[...fonts.families]} />
        </ErrorBoundary>
      </main>
      {user === null && <SignIn onSignedIn={setUser} />}
      {account && user && <AccountDialog user={user} onClose={() => setAccount(false)} onChange={setUser} />}
      {newOpen && <NewDialog store={store} onClose={() => setNewOpen(false)} />}
      {github && <GitHubDialog store={store} mode={github} onMode={setGitHub} onClose={() => setGitHub(null)} />}
      {presenting && <Presenter store={store} ck={ck} fonts={fonts} onClose={stopPresenting} speakerWindow={speakerWindow} />}
      {recoverable[0] && (
        <div className="banner" role="alert" data-testid="recovery">
          Unsaved work from {new Date(recoverable[0].savedAt).toLocaleString()} was found: <b>{recoverable[0].fileName}</b> ({recoverable[0].slides} slides).
          <button
            className="primary"
            onClick={async () => {
              if (store.dirty && !window.confirm("Replace the deck that's open now (it has unsaved changes)?")) return;
              await recover(store, recoverable[0]).catch((e) => store.showError(`Couldn't recover: ${e}`));
              nextRecoverable();
            }}
            data-testid="recover"
          >
            Recover
          </button>
          <button
            onClick={async () => {
              await remove(recoverable[0].id).catch(() => {});
              nextRecoverable();
            }}
          >
            Discard
          </button>
        </div>
      )}
      {store.conflict && (
        <div className="banner" role="alert" data-testid="conflict">
          The file changed on disk, but you have unsaved changes here.
          <button onClick={() => store.conflict?.apply()}>Load the new version</button>
          <button
            onClick={() => {
              store.conflict = null;
              store.emit();
            }}
          >
            Keep mine
          </button>
        </div>
      )}
      {store.notice && !store.error && (
        <div className="toast info" role="status" data-testid="notice">
          {store.notice}
        </div>
      )}
      {store.error && (
        <div className="toast" role="alert" data-testid="error">
          {store.error}
        </div>
      )}
    </div>
  );
}

/** Toolbar copy: writes to the system clipboard when allowed; the editor keeps its own copy either way. */
async function copyButton(store: EditorStore, cut: boolean): Promise<void> {
  const text = cut ? cmd.cutSelection(store) : cmd.copySelection(store);
  if (text) await navigator.clipboard?.writeText(text).catch(() => {});
}

/** Toolbar paste: reads the system clipboard if the browser allows it, otherwise pastes the editor's own copy. */
async function pasteButton(store: EditorStore): Promise<void> {
  const text = await navigator.clipboard?.readText().catch(() => null);
  if (!cmd.paste(store, text ?? null)) store.showError("Nothing to paste. Copy objects first (Ctrl/Cmd+C).");
}
