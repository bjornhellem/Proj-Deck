import CanvasKitInit, { type CanvasKit } from "canvaskit-wasm";

export { SlideRenderer, type DrawOptions, type Scene } from "./scene";
export { loadFonts, bundledFonts, FALLBACK_FAMILY, type Fonts, type FontSource } from "./fonts";
export { parseHex, resolveColor, resolveFont, type RGBA } from "./color";
export { Assets } from "./assets";
export { ImageStore } from "./images";
export { DomOverlay, checkEmbeddable, type EmbedCheck, type OverlayOptions, type OverlayView } from "./overlay";
export { IDENTITY, animationEnd, composeFx, ease, phaseFx, phaseLength, sampleEmphasis, sampleEnter, sampleExit, type Fx } from "./animation";
export { DEFAULT_SIZE, INDENT_EM, baseSize, bulletLabels, paragraphIndents } from "./paragraph";
export type { CanvasKit } from "canvaskit-wasm";

/** Loads CanvasKit. `wasmUrl` is where canvaskit.wasm is served from. */
export function loadCanvasKit(wasmUrl: string): Promise<CanvasKit> {
  return CanvasKitInit({ locateFile: () => wasmUrl });
}
