// Loads CanvasKit, the core and fonts once per page.
import canvasKitWasm from "canvaskit-wasm/bin/canvaskit.wasm?url";
import { DeckDocument, initCore, readDeckBytes } from "@deck/core-wasm";
import { Assets, loadCanvasKit, loadFonts, type CanvasKit, type Fonts } from "@deck/renderer";

export interface Runtime {
  ck: CanvasKit;
  fonts: Fonts;
}

let runtime: Promise<Runtime> | null = null;

/**
 * Set by a self-contained presentation file: the engine, CanvasKit and fonts as data: URLs, so
 * nothing is fetched from a server and the file works offline.
 */
interface EmbeddedRuntime {
  canvaskit: string;
  core: string;
  fonts: { family: string; url: string }[];
}
const embedded = (globalThis as { __DECK_RUNTIME__?: EmbeddedRuntime }).__DECK_RUNTIME__;

export function loadRuntime(): Promise<Runtime> {
  runtime ??= (async () => {
    const [ck] = await Promise.all([loadCanvasKit(embedded?.canvaskit ?? canvasKitWasm), initCore(embedded ? await (await fetch(embedded.core)).arrayBuffer() : undefined)]);
    return { ck, fonts: await loadFonts(ck, embedded?.fonts) };
  })();
  return runtime;
}

export interface LoadedDeck {
  doc: DeckDocument;
  assets: Assets;
}

/**
 * Loads a .deck zip or a deck.json from a URL (or bytes). Relative asset paths
 * not inside the zip resolve against the URL.
 */
export async function loadDeck(src: string | URL | Uint8Array | ArrayBuffer): Promise<LoadedDeck> {
  await loadRuntime();
  let bytes: Uint8Array;
  let base: string | null = null;
  if (typeof src === "string" || src instanceof URL) {
    base = new URL(src, location.href).href;
    const r = await fetch(base);
    if (!r.ok) throw new Error(`couldn't load ${base}: ${r.status}`);
    bytes = new Uint8Array(await r.arrayBuffer());
  } else {
    bytes = src instanceof Uint8Array ? src : new Uint8Array(src);
  }
  const pkg = await readDeckBytes(bytes);
  return { doc: DeckDocument.load(pkg.json), assets: new Assets(pkg.assets, base) };
}
