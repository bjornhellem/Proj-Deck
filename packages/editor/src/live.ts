// Live reload: show changes made to the deck file by someone else (typically
// an AI agent editing through deck-mcp) without the user doing anything.
//
// Sources, best first:
// - a deck-mcp server: server-sent events at <deck url>/../events announce each change;
// - any other URL: poll it with If-None-Match / If-Modified-Since;
// - a file opened through the File System Access API: poll its lastModified.
// New bytes identical to what the editor already has are ignored (e.g. our own save).
// With unsaved local changes, nothing is replaced: the user is asked first.
import { DeckDocument, readDeckBytes } from "@deck/core-wasm";
import { Assets } from "@deck/renderer";
import type { EditorStore } from "./store";

const POLL_MS = 1500;

function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export type LiveSource = { url: string } | { handle: FileSystemFileHandle };

export interface LiveHandle {
  stop(): void;
  /** Tell the watcher about bytes the editor itself wrote (so they're not reloaded). */
  known(bytes: Uint8Array): void;
}

/**
 * Watches the source the deck was opened from. `known` is the bytes the editor
 * currently shows. The handle is also stored on `store.live`.
 */
export function startLive(store: EditorStore, source: LiveSource, known: Uint8Array): LiveHandle {
  store.live?.stop();
  let last = known;
  let stopped = false;
  const cleanups: (() => void)[] = [];

  const incoming = async (bytes: Uint8Array, base: string | null) => {
    if (stopped || sameBytes(last, bytes)) return;
    let pkg;
    let doc: DeckDocument;
    try {
      pkg = await readDeckBytes(bytes);
      doc = DeckDocument.load(pkg.json);
    } catch {
      return; // half-written or invalid file: wait for the next change
    }
    last = bytes;
    const apply = () => store.replaceFromDisk(doc, new Assets(pkg.assets, base));
    if (store.dirty || store.textSession) {
      store.conflict = { apply };
      store.emit();
    } else apply();
  };

  if ("url" in source) {
    const url = source.url;
    let etag: string | null = null;
    let modified: string | null = null;
    const fetchNow = async () => {
      const headers: Record<string, string> = {};
      if (etag) headers["If-None-Match"] = etag;
      else if (modified) headers["If-Modified-Since"] = modified;
      const r = await fetch(url, { headers, cache: "no-store" });
      if (r.status === 304 || !r.ok) return;
      etag = r.headers.get("etag");
      modified = r.headers.get("last-modified");
      await incoming(new Uint8Array(await r.arrayBuffer()), url);
    };
    let timer = 0;
    const poll = () => {
      if (timer) return;
      timer = window.setInterval(() => void fetchNow().catch(() => {}), POLL_MS);
      cleanups.push(() => clearInterval(timer));
    };
    // deck-mcp announces changes; anything else gets polled.
    const es = new EventSource(new URL("events", url).href);
    let opened = false;
    es.addEventListener("open", () => (opened = true));
    es.addEventListener("change", () => void fetchNow().catch(() => {}));
    es.addEventListener("error", () => {
      if (!opened) {
        es.close();
        poll();
      }
    });
    cleanups.push(() => es.close());
  } else {
    const file = source.handle;
    let lastModified = 0;
    void file.getFile().then((f) => (lastModified = f.lastModified));
    const timer = window.setInterval(async () => {
      try {
        const f = await file.getFile();
        if (f.lastModified === lastModified) return;
        lastModified = f.lastModified;
        await incoming(new Uint8Array(await f.arrayBuffer()), null);
      } catch {
        // File moved or permission revoked: stop quietly.
      }
    }, POLL_MS);
    cleanups.push(() => clearInterval(timer));
  }

  const handle: LiveHandle = {
    stop: () => {
      stopped = true;
      cleanups.forEach((f) => f());
    },
    known: (bytes) => (last = bytes),
  };
  store.live = handle;
  return handle;
}
