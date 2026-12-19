// The .deck package: a zip with deck.json at the root plus an assets/ folder.
import type { Deck, SlideObject } from "./deck-types";
import { isZip, readZip, writeZip } from "./zip.ts";

export { isZip } from "./zip.ts";

/** Asset bytes keyed by their path in the deck (e.g. "assets/photo.jpg"). */
export type AssetMap = Map<string, Uint8Array>;

export interface DeckPackage {
  json: string;
  assets: AssetMap;
}

/** True for paths inside the deck (not http(s), data: or blob: URLs). */
export function isRelativeAsset(src: string): boolean {
  return !/^[a-z][a-z0-9+.-]*:/i.test(src) && !src.startsWith("/");
}

/** Every asset path the deck refers to (src, poster, fallbackImage), in order, without duplicates. */
export function referencedAssets(deck: Deck, relativeOnly = true): string[] {
  const out = new Set<string>();
  const walk = (objs: SlideObject[]) => {
    for (const o of objs) {
      const refs = o.type === "image" ? [o.src] : o.type === "video" ? [o.src, o.poster] : o.type === "embed" ? [o.fallbackImage] : o.type === "table" ? [o.source] : [];
      for (const r of refs) if (r && (!relativeOnly || isRelativeAsset(r))) out.add(r);
      if (o.type === "group") walk(o.children);
    }
  };
  deck.slides.forEach((s) => {
    walk(s.objects);
    if (s.sound?.src && (!relativeOnly || isRelativeAsset(s.sound.src))) out.add(s.sound.src);
  });
  return [...out];
}

/** Reads a .deck zip. Throws if it isn't one or has no deck.json. */
export async function unpackDeck(bytes: Uint8Array): Promise<DeckPackage> {
  if (!isZip(bytes)) throw new Error("not a .deck file (expected a zip)");
  const files = await readZip(bytes);
  const json = files.get("deck.json");
  if (!json) throw new Error(".deck file has no deck.json at its root");
  files.delete("deck.json");
  return { json: new TextDecoder().decode(json), assets: files };
}

/**
 * Writes a .deck zip: deck.json first, then the referenced assets in a stable
 * order. Assets the deck no longer refers to are left out.
 */
export async function packDeck(json: string, assets: AssetMap): Promise<Uint8Array> {
  const deck = JSON.parse(json) as Deck;
  const entries: { name: string; data: Uint8Array }[] = [{ name: "deck.json", data: new TextEncoder().encode(json) }];
  for (const path of referencedAssets(deck).sort()) {
    const data = assets.get(path);
    if (data) entries.push({ name: path, data });
  }
  return writeZip(entries);
}

/** Opens either a .deck zip or a bare deck.json from bytes. */
export async function readDeckBytes(bytes: Uint8Array): Promise<DeckPackage> {
  if (isZip(bytes)) return unpackDeck(bytes);
  return { json: new TextDecoder().decode(bytes), assets: new Map() };
}

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  flac: "audio/flac",
  csv: "text/csv",
};

export function mimeFor(path: string): string {
  return MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}
