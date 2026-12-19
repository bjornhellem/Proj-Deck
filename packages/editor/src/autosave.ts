// Autosave and recovery. While a deck has unsaved changes, this tab keeps a copy in the browser
// (IndexedDB) a couple of seconds after each edit, plus a heartbeat. A copy whose tab stopped
// beating (crash, frozen computer, closed without saving) is offered for recovery the next time
// the editor opens. Saving normally removes the copy.
//
// Cheap by design: the deck JSON is written at most every two seconds while editing, and each
// media file is stored once, not on every save.
import { DeckDocument } from "@deck/core-wasm";
import { Assets } from "@deck/renderer";
import type { EditorStore } from "./store";

const DB_NAME = "proj-deck-autosave";
const DELAY = 2000;
const HEARTBEAT = 5000;
/** A copy whose tab hasn't beaten for this long is considered abandoned. */
const STALE = 15000;

export interface Recoverable {
  id: string;
  fileName: string;
  json: string;
  savedAt: number;
  alive: number;
  assetPaths: string[];
  slides: number;
}

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("sessions", { keyPath: "id" });
      r.result.createObjectStore("assets");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/** Starts autosaving `store` for this tab. Returns a stop function. */
export function startAutosave(store: EditorStore): () => void {
  if (typeof indexedDB === "undefined") return () => {};
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastRev = -1;
  let stored = false;
  const written = new Set<string>();

  const write = async () => {
    timer = undefined;
    if (!store.dirty) return clear();
    const rev = store.doc.rev;
    if (rev === lastRev && stored) return;
    lastRev = rev;
    const files = store.assets.files;
    const fresh = [...files.keys()].filter((p) => !written.has(p));
    const record: Recoverable = {
      id,
      fileName: store.fileName,
      json: store.doc.toJson(),
      savedAt: Date.now(),
      alive: Date.now(),
      assetPaths: [...files.keys()],
      slides: store.doc.deck().slides.length,
    };
    try {
      await tx(["sessions", "assets"], "readwrite", (t) => {
        for (const p of fresh) t.objectStore("assets").put(files.get(p), `${id}|${p}`);
        t.objectStore("sessions").put(record);
      });
      fresh.forEach((p) => written.add(p));
      stored = true;
    } catch {
      /* storage full or blocked: autosave is best effort */
    }
  };

  const clear = async () => {
    if (!stored) return;
    stored = false;
    written.clear();
    lastRev = -1;
    await remove(id).catch(() => {});
  };

  const unsubscribe = store.subscribe(() => {
    if (!store.dirty) {
      clearTimeout(timer);
      timer = undefined;
      void clear();
    } else if (store.doc.rev !== lastRev && !timer) timer = setTimeout(() => void write(), DELAY);
  });
  const beat = setInterval(() => {
    if (stored) void tx(["sessions"], "readwrite", (t) => {
      const s = t.objectStore("sessions");
      const g = s.get(id);
      g.onsuccess = () => g.result && s.put({ ...g.result, alive: Date.now() });
    }).catch(() => {});
  }, HEARTBEAT);
  // Leaving the page: write right away (best effort; the browser may not wait for it).
  const flush = () => {
    if (store.dirty) {
      clearTimeout(timer);
      void write();
    }
  };
  addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", flush);
  return () => {
    unsubscribe();
    clearInterval(beat);
    clearTimeout(timer);
    removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", flush);
  };
}

/** Copies left by tabs that are gone (newest first). */
export async function findRecoverable(): Promise<Recoverable[]> {
  if (typeof indexedDB === "undefined") return [];
  try {
    const all = ((await tx(["sessions"], "readonly", (t) => t.objectStore("sessions").getAll())) ?? []) as Recoverable[];
    const now = Date.now();
    return all.filter((r) => now - r.alive > STALE).sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

/** Opens a recovered copy in the editor (as unsaved work) and removes it from storage. */
export async function recover(store: EditorStore, r: Recoverable): Promise<void> {
  const files = new Map<string, Uint8Array>();
  await tx(["assets"], "readonly", (t) => {
    for (const p of r.assetPaths) {
      const g = t.objectStore("assets").get(`${r.id}|${p}`);
      g.onsuccess = () => g.result && files.set(p, g.result as Uint8Array);
    }
  });
  const doc = DeckDocument.load(r.json);
  store.load(doc, r.fileName.replace(/( \(recovered\))?$/, " (recovered)"), null, new Assets(files, null));
  // Still unsaved: keep it marked so it autosaves here and Save is offered.
  store.savedRev = -1;
  store.emit();
  await remove(r.id);
}

/** Deletes a copy and its media. */
export async function remove(id: string): Promise<void> {
  await tx(["sessions", "assets"], "readwrite", (t) => {
    t.objectStore("sessions").delete(id);
    t.objectStore("assets").delete(IDBKeyRange.bound(`${id}|`, `${id}|\uffff`));
  });
}
