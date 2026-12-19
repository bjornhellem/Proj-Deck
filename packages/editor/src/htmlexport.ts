// Export as a self-contained presentation: one .html file with the deck, the player, the engine,
// CanvasKit and fonts inside. Double-click it and it plays in any modern browser, offline, with
// arrow keys and fullscreen. The editor can open the file again (it reads the deck back out).
//
// Size: about 10 MB plus the deck's media, mostly CanvasKit. Needs the player built
// (`pnpm build:player`, which `pnpm build` does first).
import canvasKitWasm from "canvaskit-wasm/bin/canvaskit.wasm?url";
import coreWasm from "../../core-wasm/pkg/deck_core_bg.wasm?url";
import { packDeck } from "@deck/core-wasm";
import { bundledFonts } from "@deck/renderer";
import type { EditorStore } from "./store";

// The built player as text. A glob, so a missing build is a clear message instead of a build error.
const playerBuild = import.meta.glob("../../player/dist/deck-player.js", { query: "?raw", import: "default" }) as Record<string, () => Promise<string>>;

const DATA_RE = /<script type="application\/x-deck" id="deck-data">([\s\S]*?)<\/script>/;

/** True if these bytes look like a presentation exported by `exportHtml`. */
export function isExportedHtml(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart().toLowerCase();
  return head.startsWith("<!doctype html") && head.includes("proj-deck");
}

/** The .deck (or deck.json) bytes inside an exported presentation. */
export function deckFromHtml(bytes: Uint8Array): Uint8Array {
  const m = DATA_RE.exec(new TextDecoder().decode(bytes));
  if (!m) throw new Error("this HTML file has no presentation inside");
  return fromBase64(m[1]);
}

export async function exportHtml(store: EditorStore): Promise<void> {
  const load = Object.values(playerBuild)[0];
  if (!load) return store.showError("HTML export needs the player built first: run `pnpm build:player`, then reload the editor.");
  store.showNotice("Building the presentation file…");
  try {
    const [player, ck, core, fonts, deck] = await Promise.all([
      load(),
      bytes(canvasKitWasm),
      bytes(coreWasm),
      Promise.all(bundledFonts.map(async (f) => ({ family: f.family, url: `data:font/ttf;base64,${toBase64(await bytes(f.url))}` }))),
      packDeck(store.doc.toJson(), store.assets.files),
    ]);
    const title = escapeHtml(store.fileName.replace(/\s*\(GitHub\)$/, "").replace(/(\.deck)?(\.json|\.deck)$/i, "") || "Presentation");
    const runtime = { canvaskit: `data:application/wasm;base64,${toBase64(ck)}`, core: `data:application/wasm;base64,${toBase64(core)}`, fonts };
    const html = `<!doctype html>
<!-- proj-deck presentation. Open in a browser to present: arrow keys, Space, F for fullscreen. -->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="proj-deck">
<title>${title}</title>
<style>html,body{margin:0;height:100%;background:#000}#deck{position:fixed;inset:0}</style>
</head>
<body>
<div id="deck"></div>
<script type="application/x-deck" id="deck-data">${toBase64(deck)}</script>
<script>window.__DECK_RUNTIME__=${JSON.stringify(runtime)};</script>
<script type="module">${player.replace(/<\/script/gi, "<\\/script")}</script>
<script>addEventListener("keydown",function(e){if((e.key==="f"||e.key==="F")&&!e.metaKey&&!e.ctrlKey){var d=document.getElementById("deck");document.fullscreenElement?document.exitFullscreen():d.requestFullscreen&&d.requestFullscreen()}});</script>
</body>
</html>
`;
    await saveFile(html, `${title}.html`);
    store.showNotice(`Exported ${title}.html (${(html.length / 1048576).toFixed(1)} MB). It plays offline in any browser.`);
  } catch (e) {
    if ((e as DOMException).name !== "AbortError") store.showError(`HTML export failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function bytes(url: string): Promise<Uint8Array> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`couldn't load ${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

function toBase64(data: Uint8Array): string {
  let s = "";
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

async function saveFile(text: string, name: string): Promise<void> {
  const w = window as unknown as { showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandle> };
  if (w.showSaveFilePicker) {
    const handle = await w.showSaveFilePicker({ suggestedName: name, types: [{ description: "Presentation (HTML)", accept: { "text/html": [".html"] } }] });
    const ws = await handle.createWritable();
    await ws.write(text);
    await ws.close();
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/html" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
