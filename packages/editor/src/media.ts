// Inserting images, videos and web embeds. Media files become deck assets
// (saved inside the .deck), and new objects get a box with the media's aspect.
import type { SlideObject } from "@deck/core-wasm";
import type { EditorStore } from "./store";

const MAX_FRACTION = 0.6; // new media fit within 60% of the slide

/** Largest box with aspect w:h that fits in the given fraction of the slide. */
function fitBox(store: EditorStore, w: number, h: number) {
  const s = store.doc.deck().size;
  const k = Math.min((s.w * MAX_FRACTION) / w, (s.h * MAX_FRACTION) / h, 1e9);
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

/** Centre a box on a slide point (default: the slide centre). */
function place(store: EditorStore, box: { w: number; h: number }, at?: [number, number]) {
  const s = store.doc.deck().size;
  const [cx, cy] = at ?? [s.w / 2, s.h / 2];
  return { x: Math.round(cx - box.w / 2), y: Math.round(cy - box.h / 2), ...box };
}

function add(store: EditorStore, object: SlideObject) {
  if (store.apply({ op: "addObject", slide: store.slideId, object })) store.select([object.id]);
}

async function bytesOf(file: Blob) {
  return new Uint8Array(await file.arrayBuffer());
}

export async function insertImage(store: EditorStore, file: File, at?: [number, number]): Promise<void> {
  const data = await bytesOf(file);
  let size = { w: 800, h: 600 };
  try {
    const bmp = await createImageBitmap(file);
    size = { w: bmp.width, h: bmp.height };
    bmp.close();
  } catch {
    return store.showError(`${file.name} isn't an image this browser can read.`);
  }
  const src = store.assets.freshPath(file.name);
  store.assets.add(src, data);
  add(store, { id: store.freshId("image"), type: "image", ...place(store, fitBox(store, size.w, size.h), at), src });
}

/** Reads a video's size and grabs a frame as a poster (JPEG), for thumbnails and before playback. */
async function probeVideo(file: File): Promise<{ w: number; h: number; poster: Uint8Array | null }> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true;
  v.preload = "auto";
  v.src = url;
  try {
    await new Promise<void>((ok, fail) => {
      v.onloadeddata = () => ok();
      v.onerror = () => fail(new Error("unreadable video"));
      setTimeout(() => fail(new Error("timed out reading video")), 10_000);
    });
    const w = v.videoWidth || 1280;
    const h = v.videoHeight || 720;
    let poster: Uint8Array | null = null;
    try {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d")!.drawImage(v, 0, 0, w, h);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", 0.85));
      if (blob) poster = await bytesOf(blob);
    } catch {
      // No poster: thumbnails show a placeholder instead.
    }
    return { w, h, poster };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function insertVideo(store: EditorStore, file: File, at?: [number, number]): Promise<void> {
  let info;
  try {
    info = await probeVideo(file);
  } catch (e) {
    return store.showError(`${file.name}: ${e instanceof Error ? e.message : e}. Try MP4 (H.264) or WebM.`);
  }
  const src = store.assets.freshPath(file.name);
  store.assets.add(src, await bytesOf(file));
  let poster: string | undefined;
  if (info.poster) {
    poster = store.assets.freshPath(file.name.replace(/\.[^.]+$/, "") + "-poster.jpg");
    store.assets.add(poster, info.poster);
  }
  add(store, {
    id: store.freshId("video"),
    type: "video",
    ...place(store, fitBox(store, info.w, info.h), at),
    src,
    ...(poster ? { poster } : {}),
    autoplay: true,
    loop: true,
    muted: true,
  });
}

export function insertEmbed(store: EditorStore, url: string): void {
  const u = url.trim();
  if (!/^https?:\/\/\S+$/i.test(u)) return store.showError("Enter a web address starting with http:// or https://");
  add(store, { id: store.freshId("embed"), type: "embed", ...place(store, fitBox(store, 16, 10)), url: u });
}

/** Inserts dropped or picked files by type. */
export async function insertFiles(store: EditorStore, files: File[], at?: [number, number]): Promise<void> {
  for (const f of files) {
    if (f.type.startsWith("image/")) await insertImage(store, f, at);
    else if (f.type.startsWith("video/")) await insertVideo(store, f, at);
  }
}

/** Uploads a file as an asset and returns its deck path (e.g. for a poster or fallback image). */
export async function addAssetFile(store: EditorStore, file: File): Promise<string> {
  const path = store.assets.freshPath(file.name);
  store.assets.add(path, await bytesOf(file));
  return path;
}
