import { createRoot } from "react-dom/client";
import canvasKitWasm from "canvaskit-wasm/bin/canvaskit.wasm?url";
import { DeckDocument, initCore } from "@deck/core-wasm";
import { loadCanvasKit, loadFonts } from "@deck/renderer";
import { App } from "./App";
import { demoDeck, stressDeck } from "./samples";
import { EditorStore } from "./store";
import "./styles.css";

/** Which deck to start with: ?deck=<url>, ?stress=<n>, or the bundled demo. */
async function initialDeck(): Promise<{ text: string; name: string }> {
  const q = new URLSearchParams(location.search);
  const url = q.get("deck");
  if (url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`couldn't load ${url}: ${r.status}`);
    return { text: await r.text(), name: url.split("/").pop() || "deck.json" };
  }
  const n = Number(q.get("stress"));
  if (n > 0) return { text: stressDeck(n), name: `stress-${n}.deck.json` };
  return { text: demoDeck, name: "demo.deck.json" };
}

async function main() {
  const root = createRoot(document.getElementById("root")!);
  try {
    const [ck, , deck] = await Promise.all([loadCanvasKit(canvasKitWasm), initCore(), initialDeck()]);
    const fonts = await loadFonts(ck);
    const store = new EditorStore(DeckDocument.load(deck.text), deck.name);
    // Handle for debugging and end-to-end tests.
    (window as unknown as { __deck: EditorStore }).__deck = store;
    root.render(<App store={store} ck={ck} fonts={fonts} />);
  } catch (e) {
    root.render(<pre className="fatal">Failed to start: {String(e)}</pre>);
    throw e;
  }
}

void main();
