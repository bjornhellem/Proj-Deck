import type { CanvasKit, TypefaceFontProvider } from "canvaskit-wasm";

export interface FontSource {
  family: string;
  url: string;
}

/** Fonts bundled with the renderer (SIL Open Font License, see fonts/OFL-*.txt). */
export const bundledFonts: FontSource[] = [
  { family: "Inter", url: new URL("../fonts/Inter.ttf", import.meta.url).href },
  { family: "Inter", url: new URL("../fonts/Inter-Italic.ttf", import.meta.url).href },
  { family: "Space Grotesk", url: new URL("../fonts/SpaceGrotesk.ttf", import.meta.url).href },
];

/** Family used when a deck names a font we don't have. */
export const FALLBACK_FAMILY = "Inter";

export interface Fonts {
  provider: TypefaceFontProvider;
  families: Set<string>;
}

/** Fetches font files and registers them with a CanvasKit font provider. */
export async function loadFonts(ck: CanvasKit, sources: FontSource[] = bundledFonts, load = fetchBytes): Promise<Fonts> {
  const provider = ck.TypefaceFontProvider.Make();
  const families = new Set<string>();
  const datas = await Promise.all(sources.map((s) => load(s.url)));
  sources.forEach((s, i) => {
    provider.registerFont(datas[i], s.family);
    families.add(s.family);
  });
  return { provider, families };
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`failed to load font ${url}: ${r.status}`);
  return r.arrayBuffer();
}
