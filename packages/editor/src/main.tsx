import { createRoot } from "react-dom/client";
import canvasKitWasm from "canvaskit-wasm/bin/canvaskit.wasm?url";
import { DeckDocument, initCore, readDeckBytes, referencedAssets } from "@deck/core-wasm";
import { Assets, loadCanvasKit, loadFonts } from "@deck/renderer";
import { App } from "./App";
import { demoAssetUrls, demoDeck, stressDeck } from "./samples";
import { EditorStore } from "./store";
import "./styles.css";

interface Initial {
  json: string;
  name: string;
  assets: Assets;
}

/** Which deck to start with: ?deck=<url of .deck or deck.json>, ?stress=<n>, or the bundled demo. */
async function initialDeck(): Promise<Initial> {
  const q = new URLSearchParams(location.search);
  const url = q.get("deck");
  if (url) {
    const abs = new URL(url, location.href).href;
    const r = await fetch(abs);
    if (!r.ok) throw new Error(`couldn't load ${url}: ${r.status}`);
    const pkg = await readDeckBytes(new Uint8Array(await r.arrayBuffer()));
    return { json: pkg.json, name: abs.split("/").pop() || "deck.json", assets: new Assets(pkg.assets, abs) };
  }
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
    const store = new EditorStore(DeckDocument.load(deck.json), deck.name, ck, deck.assets);
    // Handle for debugging and end-to-end tests.
    (window as unknown as { __deck: EditorStore }).__deck = store;
    root.render(<App store={store} ck={ck} fonts={fonts} />);
  } catch (e) {
    root.render(<pre className="fatal">Failed to start: {String(e)}</pre>);
    throw e;
  }
}

void main();
