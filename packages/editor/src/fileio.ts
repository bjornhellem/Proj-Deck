// Open/save decks. A deck is saved as a bare deck.json when it has no asset
// files, and as a .deck zip (deck.json + assets/) when it has. Uses the File
// System Access API where available (so Save writes back to the same file),
// otherwise <input type=file> and a download.
import { DeckDocument, DeckError, isRelativeAsset, packDeck, readDeckBytes, referencedAssets } from "@deck/core-wasm";
import { Assets } from "@deck/renderer";
import { startLive } from "./live";
import { remoteOf, saveDeck } from "./github";
import { deckFromHtml, isExportedHtml } from "./htmlexport";
import { importPptx } from "./pptx";
import type { EditorStore } from "./store";

type Picker = {
  showOpenFilePicker?: (o?: object) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (o?: object) => Promise<FileSystemFileHandle>;
};
const w = window as unknown as Picker;
const OPEN_TYPES = [
  {
    description: "Deck or PowerPoint",
    accept: { "application/json": [".json"], "application/zip": [".deck"], "text/html": [".html"], "application/vnd.openxmlformats-officedocument.presentationml.presentation": [".pptx"] },
  },
];
const JSON_TYPES = [{ description: "Deck JSON", accept: { "application/json": [".json"] } }];
const DECK_TYPES = [{ description: "Deck package", accept: { "application/zip": [".deck"] } }];

/** Opens bytes of a .deck or deck.json. `base` resolves assets that aren't inside the file. */
export async function loadBytes(store: EditorStore, bytes: Uint8Array, name: string, handle: FileSystemFileHandle | null = null, base: string | null = null): Promise<boolean> {
  try {
    // PowerPoint: convert, and say what couldn't come across.
    if (/\.pptx$/i.test(name)) {
      const imp = await importPptx(bytes);
      store.load(DeckDocument.load(imp.json), name.replace(/\.pptx$/i, ".deck"), null, new Assets(imp.assets, null));
      store.savedRev = -1; // a new deck: unsaved until saved
      store.emit();
      const left = Object.entries(imp.skipped).map(([what, n]) => `${n} ${what}`);
      store.showNotice(`Imported ${imp.slides} slide${imp.slides === 1 ? "" : "s"} from PowerPoint.${left.length ? ` Not brought across: ${left.slice(0, 4).join(", ")}${left.length > 4 ? "…" : ""}.` : ""}`);
      return true;
    }
    // A presentation exported as .html: edit the deck inside it (saving writes a .deck or deck.json).
    if (isExportedHtml(bytes)) {
      bytes = deckFromHtml(bytes);
      name = name.replace(/\.html?$/i, ".deck");
      handle = null;
    }
    const pkg = await readDeckBytes(bytes);
    const doc = DeckDocument.load(pkg.json);
    const assets = new Assets(pkg.assets, base);
    store.load(doc, name, handle, assets);
    // Assets a bare deck.json refers to but we can't reach (no base URL).
    const missing = referencedAssets(doc.deck()).filter((p) => !assets.files.has(p) && !base);
    if (missing.length) store.showError(`${missing.length} asset file(s) aren't available (open the .deck, or the deck from its folder's URL): ${missing.slice(0, 3).join(", ")}`);
    return true;
  } catch (e) {
    store.showError(`Couldn't open ${name}: ${e instanceof DeckError || e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** Opens via the file picker; returns false if the caller should fall back to the <input>. */
export async function openWithPicker(store: EditorStore): Promise<boolean> {
  if (!w.showOpenFilePicker) return false;
  try {
    const [handle] = await w.showOpenFilePicker({ types: OPEN_TYPES });
    const file = await handle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Watch the file, so edits made by others (e.g. an AI agent) show up live.
    // Imports (PowerPoint, exported .html) become new decks: nothing to watch.
    const imported = /\.(pptx|html?)$/i.test(file.name);
    if (await loadBytes(store, bytes, file.name, imported ? null : handle) && !imported) startLive(store, { handle }, bytes);
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") store.showError(String(e));
  }
  return true;
}

export async function openFile(store: EditorStore, file: File): Promise<void> {
  await loadBytes(store, new Uint8Array(await file.arrayBuffer()), file.name);
}

/** True when the deck needs to be saved as a .deck package (it has asset files). */
function needsPackage(store: EditorStore): boolean {
  return store.fileName.endsWith(".deck") || referencedAssets(store.doc.deck()).some((p) => store.assets.files.has(p));
}

function packageName(name: string): string {
  return name.replace(/(\.deck)?\.json$/i, "") + (name.endsWith(".deck") ? "" : ".deck");
}

export async function save(store: EditorStore, saveAs = false): Promise<void> {
  // A deck opened from (or saved to) GitHub saves back there; Save As writes a local file.
  if (!saveAs && remoteOf(store)) return void (await saveDeck(store, null));
  const json = store.doc.toJson();
  const pack = needsPackage(store);
  let name = store.fileName;
  // Switching from deck.json to .deck: a new file, so ask where (or download).
  if (pack && !name.endsWith(".deck")) {
    name = packageName(name);
    saveAs = true;
  }
  try {
    let data: Uint8Array | string = json;
    if (pack) {
      data = await packDeck(json, store.assets.files);
      const missing = referencedAssets(store.doc.deck()).filter((p) => isRelativeAsset(p) && !store.assets.files.has(p));
      if (missing.length) store.showError(`Saved without ${missing.length} missing asset file(s): ${missing.slice(0, 3).join(", ")}`);
    }
    const types = pack ? DECK_TYPES : JSON_TYPES;
    if (!saveAs && store.fileHandle) {
      await write(store.fileHandle, data);
    } else if (w.showSaveFilePicker) {
      const handle = await w.showSaveFilePicker({ suggestedName: name, types });
      await write(handle, data);
      store.fileHandle = handle;
      name = handle.name;
    } else {
      download(data, name, pack ? "application/zip" : "application/json");
    }
    store.fileName = name;
    store.live?.known(typeof data === "string" ? new TextEncoder().encode(data) : data);
    store.markSaved();
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") store.showError(`Save failed: ${e}`);
  }
}

async function write(handle: FileSystemFileHandle, data: Uint8Array | string) {
  const ws = await handle.createWritable();
  await ws.write(data as FileSystemWriteChunkType);
  await ws.close();
}

function download(data: Uint8Array | string, name: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
