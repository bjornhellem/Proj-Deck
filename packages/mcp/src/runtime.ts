// Loads the deck core (WASM), CanvasKit and the bundled fonts in Node.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import CanvasKitInit from "canvaskit-wasm";
import { initCoreSync } from "@deck/core-wasm";
import { bundledFonts, loadFonts, type CanvasKit, type Fonts } from "@deck/renderer";

export interface NodeRuntime {
  ck: CanvasKit;
  fonts: Fonts;
}

let runtime: Promise<NodeRuntime> | null = null;

export function loadNodeRuntime(): Promise<NodeRuntime> {
  runtime ??= (async () => {
    // The core's .wasm sits in packages/core-wasm/pkg (same relative path from src/ and dist/).
    initCoreSync(readFileSync(new URL("../../core-wasm/pkg/deck_core_bg.wasm", import.meta.url)));
    const require = createRequire(import.meta.url);
    const ck = await CanvasKitInit({ locateFile: (f: string) => require.resolve(`canvaskit-wasm/bin/${f}`) });
    // The renderer's font files, located from here (works from src/ and from the dist/ bundle).
    const sources = bundledFonts.map((f) => ({ ...f, url: new URL(`../../renderer/fonts/${f.url.split("/").pop()}`, import.meta.url).href }));
    const fonts = await loadFonts(ck, sources, async (url) => {
      const b = await readFile(url.startsWith("file:") ? fileURLToPath(url) : url);
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    });
    return { ck, fonts };
  })();
  return runtime;
}
