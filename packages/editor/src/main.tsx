import { createRoot } from "react-dom/client";
import canvasKitWasm from "canvaskit-wasm/bin/canvaskit.wasm?url";
import { DeckDocument, initCore, readDeckBytes, referencedAssets } from "@deck/core-wasm";
import { Assets, bundledFonts, loadCanvasKit, loadFonts } from "@deck/renderer";
import { App } from "./App";
import { startAutosave } from "./autosave";
import { demoAssetUrls, demoDeck, stressDeck, treeDeck } from "./samples";
import { startLive } from "./live";
import { EditorStore } from "./store";
import "./styles.css";

interface Initial {
  json: string;
  name: string;
  assets: Assets;
  /** Where it came from, for live reload (?deck=<url>). */
  url?: string;
  bytes?: Uint8Array;
}

/** Which deck to start with: ?deck=<url of .deck or deck.json>, ?stress=<n>, or the bundled demo. */
async function initialDeck(): Promise<Initial> {
  const q = new URLSearchParams(location.search);
  const url = q.get("deck");
  if (url) {
    const abs = new URL(url, location.href).href;
    const r = await fetch(abs);
    if (!r.ok) throw new Error(`couldn't load ${url}: ${r.status}`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const pkg = await readDeckBytes(bytes);
    // deck-mcp serves the file at /deck; show the real file name if it tells us.
    let name = abs.split("/").pop() || "deck.json";
    try {
      const info = await (await fetch(new URL("./", abs))).json();
      if (typeof info.file === "string") name = info.file.split(/[\\/]/).pop();
    } catch {
      // not deck-mcp
    }
    return { json: pkg.json, name, assets: new Assets(pkg.assets, abs), url: abs, bytes };
  }
  if (q.get("sample") === "tree") return { json: treeDeck, name: "tree.deck.json", assets: new Assets() };
  const n = Number(q.get("stress"));
  if (n > 0) return { json: stressDeck(n), name: `stress-${n}.deck.json`, assets: new Assets() };
  // The demo's assets are bundled; load them into memory so saving makes a complete .deck.
  const files = new Map<string, Uint8Array>();
  const paths = referencedAssets(JSON.parse(demoDeck));
  await Promise.all(
    paths.map(async (p) => {
      const u = demoAssetUrls[p];
      if (u) files.set(p, new Uint8Array(await (await fetch(u)).arrayBuffer()));
    }),
  );
  return { json: demoDeck, name: "demo.deck", assets: new Assets(files) };
}

async function main() {
  const root = createRoot(document.getElementById("root")!);
  try {
    const [ck, , deck] = await Promise.all([loadCanvasKit(canvasKitWasm), initCore(), initialDeck()]);
    const fonts = await loadFonts(ck);
    // The same font files for the DOM text editor, so editing looks like the canvas.
    await Promise.all(
      bundledFonts.map((f) => {
        const face = new FontFace(f.family, `url(${f.url})`, { weight: "100 900", style: /italic/i.test(f.url) ? "italic" : "normal" });
        document.fonts.add(face);
        return face.load().catch(() => {});
      }),
    );
    const store = new EditorStore(DeckDocument.load(deck.json), deck.name, ck, deck.assets);
    // Handle for debugging and end-to-end tests.
    (window as unknown as { __deck: EditorStore }).__deck = store;
    // Follow changes to a deck loaded from a URL (e.g. an agent editing via deck-mcp).
    if (deck.url && deck.bytes && new URLSearchParams(location.search).get("live") !== "0") startLive(store, { url: deck.url }, deck.bytes);
    // Keep a copy of unsaved work in the browser, for recovery after a crash.
    startAutosave(store);
    root.render(<App store={store} ck={ck} fonts={fonts} />);
  } catch (e) {
    root.render(<pre className="fatal">Failed to start: {String(e)}</pre>);
    throw e;
  }
}

void main();
