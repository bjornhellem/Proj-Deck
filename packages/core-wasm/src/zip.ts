// Minimal zip reader/writer (no dependencies). Deflate uses the platform's
// CompressionStream / DecompressionStream ("deflate-raw"), available in modern
// browsers and Node ≥ 18. Supports stored and deflated entries, UTF-8 names,
// no encryption, no zip64 (entries and archives under 4 GiB).
//
// Writing is deterministic: fixed timestamps and the given entry order, so the
// same deck always zips to the same bytes.

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const UTF8_FLAG = 0x0800;
const DOS_DATE_1980 = 0x0021; // 1980-01-01
const MAX_TOTAL = 2 ** 31; // refuse archives that inflate past 2 GiB

// ------------------------------------------------------------------ CRC-32

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ----------------------------------------------------------------- streams

async function transform(data: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const body = new Blob([data as BlobPart]).stream().pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(body).arrayBuffer());
}
const deflate = (d: Uint8Array) => transform(d, new CompressionStream("deflate-raw"));
const inflate = (d: Uint8Array) => transform(d, new DecompressionStream("deflate-raw"));

/** Formats that are already compressed gain nothing from deflate. */
const STORE_EXT = /\.(png|jpe?g|gif|webp|avif|mp4|m4v|webm|mov|mp3|m4a|ogg|woff2?|zip)$/i;

// ------------------------------------------------------------------ helpers

/** Rejects absolute paths and "..": entries must stay inside the archive. */
export function safeEntryName(name: string): string {
  const n = name.replace(/\\/g, "/");
  if (!n || n.startsWith("/") || /^[a-z]:/i.test(n) || n.split("/").some((p) => p === ".." || p === "")) {
    throw new Error(`unsafe path in zip: ${JSON.stringify(name)}`);
  }
  return n;
}

// ------------------------------------------------------------------ writing

export async function writeZip(entries: ZipEntry[]): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const e of entries) {
    const name = enc.encode(safeEntryName(e.name));
    const crc = crc32(e.data);
    let method = 0;
    let body = e.data;
    if (!STORE_EXT.test(e.name) && e.data.length > 64) {
      const z = await deflate(e.data);
      if (z.length < e.data.length) {
        method = 8;
        body = z;
      }
    }
    if (body.length >= 0xffffffff || offset >= 0xffffffff) throw new Error("zip too large (zip64 not supported)");

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, SIG_LOCAL, true);
    local.setUint16(4, 20, true); // version needed: 2.0
    local.setUint16(6, UTF8_FLAG, true);
    local.setUint16(8, method, true);
    local.setUint16(10, 0, true); // time
    local.setUint16(12, DOS_DATE_1980, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, e.data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true); // extra length

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, SIG_CENTRAL, true);
    cd.setUint16(4, 20, true); // version made by
    cd.setUint16(6, 20, true); // version needed
    cd.setUint16(8, UTF8_FLAG, true);
    cd.setUint16(10, method, true);
    cd.setUint16(12, 0, true);
    cd.setUint16(14, DOS_DATE_1980, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, body.length, true);
    cd.setUint32(24, e.data.length, true);
    cd.setUint16(28, name.length, true);
    // extra, comment, disk, internal/external attributes: 0
    cd.setUint32(42, offset, true);

    chunks.push(new Uint8Array(local.buffer), name, body);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + body.length;
  }

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, SIG_END, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);

  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of all) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

// ------------------------------------------------------------------ reading

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
}

export async function readZip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();
  // The end-of-central-directory record is in the last 22 + 65535 bytes.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) === SIG_END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip file (no end of central directory)");
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const out = new Map<string, Uint8Array>();
  let total = 0;

  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || v.getUint32(p, true) !== SIG_CENTRAL) throw new Error("corrupt zip central directory");
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const crc = v.getUint32(p + 16, true);
    const csize = v.getUint32(p + 20, true);
    const usize = v.getUint32(p + 24, true);
    const nlen = v.getUint16(p + 28, true);
    const xlen = v.getUint16(p + 30, true);
    const clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const rawName = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (rawName.endsWith("/")) continue; // directory entry
    const name = safeEntryName(rawName);
    if (flags & 1) throw new Error(`encrypted zip entries are not supported (${name})`);
    if (csize === 0xffffffff || usize === 0xffffffff) throw new Error("zip64 is not supported");
    total += usize;
    if (total > MAX_TOTAL) throw new Error("zip contents too large");
    if (v.getUint32(local, true) !== SIG_LOCAL) throw new Error(`corrupt zip entry ${name}`);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = bytes.subarray(start, start + csize);
    let data: Uint8Array;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflate(raw);
    else throw new Error(`unsupported zip compression method ${method} (${name})`);
    if (data.length !== usize || crc32(data) !== crc) throw new Error(`zip entry ${name} is corrupt (size or CRC mismatch)`);
    out.set(name, data);
  }
  return out;
}
