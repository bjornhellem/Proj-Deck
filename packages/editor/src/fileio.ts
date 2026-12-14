// Open/save deck.json. Uses the File System Access API where available
// (so Save writes back to the same file), otherwise <input type=file> and a download.
import { DeckDocument, DeckError } from "@deck/core-wasm";
import type { EditorStore } from "./store";

type Picker = {
  showOpenFilePicker?: (o?: object) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (o?: object) => Promise<FileSystemFileHandle>;
};
const w = window as unknown as Picker;
const types = [{ description: "Deck", accept: { "application/json": [".json"] } }];

export function loadText(store: EditorStore, text: string, name: string, handle: FileSystemFileHandle | null = null): boolean {
  try {
    store.load(DeckDocument.load(text), name, handle);
    return true;
  } catch (e) {
    store.showError(`Couldn't open ${name}: ${e instanceof DeckError ? e.message : String(e)}`);
    return false;
  }
}

/** Opens via the file picker; returns false if the caller should fall back to the <input>. */
export async function openWithPicker(store: EditorStore): Promise<boolean> {
  if (!w.showOpenFilePicker) return false;
  try {
    const [handle] = await w.showOpenFilePicker({ types });
    const file = await handle.getFile();
    loadText(store, await file.text(), file.name, handle);
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") store.showError(String(e));
  }
  return true;
}

export async function openFile(store: EditorStore, file: File): Promise<void> {
  loadText(store, await file.text(), file.name);
}

export async function save(store: EditorStore, saveAs = false): Promise<void> {
  const text = store.doc.toJson();
  try {
    if (!saveAs && store.fileHandle) {
      await write(store.fileHandle, text);
    } else if (w.showSaveFilePicker) {
      const handle = await w.showSaveFilePicker({ suggestedName: store.fileName, types });
      await write(handle, text);
      store.fileHandle = handle;
      store.fileName = handle.name;
    } else {
      download(text, store.fileName);
    }
    store.markSaved();
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") store.showError(`Save failed: ${e}`);
  }
}

async function write(handle: FileSystemFileHandle, text: string) {
  const ws = await handle.createWritable();
  await ws.write(text);
  await ws.close();
}

function download(text: string, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
