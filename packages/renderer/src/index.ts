import CanvasKitInit, { type CanvasKit } from "canvaskit-wasm";

export { SlideRenderer, type DrawOptions } from "./scene";
export { loadFonts, bundledFonts, FALLBACK_FAMILY, type Fonts, type FontSource } from "./fonts";
export { parseHex, resolveColor, resolveFont, type RGBA } from "./color";
export type { CanvasKit } from "canvaskit-wasm";

/** Loads CanvasKit. `wasmUrl` is where canvaskit.wasm is served from. */
export function loadCanvasKit(wasmUrl: string): Promise<CanvasKit> {
  return CanvasKitInit({ locateFile: () => wasmUrl });
}
