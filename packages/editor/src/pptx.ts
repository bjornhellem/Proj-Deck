// PowerPoint import (.pptx), in the browser. Brings across what most business decks are made of:
// slide size and order, the theme's colours and fonts, backgrounds, text boxes and placeholders
// (paragraphs, runs, bold/italic/underline, sizes, colours, alignment, bullets and numbering),
// rectangles, rounded rectangles and ellipses with fill and outline, lines, pictures (with crop),
// tables, groups (flattened) and speaker notes. Anything else (charts, SmartArt, WordArt effects,
// animations, other shapes) is skipped and counted, so the person knows what to check.
import { readZip, type Deck, type Paragraph, type Run, type Slide, type SlideObject, type Theme } from "@deck/core-wasm";

const NS = {
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
};
const EMU_PER_PT = 12700;
const WIDTH = 1600;

export interface PptxImport {
  json: string;
  /** Media files by deck path ("assets/image1.png"). */
  assets: Map<string, Uint8Array>;
  /** What was left out, e.g. { chart: 2, smartArt: 1 }. */
  skipped: Record<string, number>;
  slides: number;
}

type El = Element;
const kids = (e: El | null | undefined, ns: string, name: string): El[] => (e ? Array.from(e.children).filter((c) => c.namespaceURI === ns && c.localName === name) : []);
const kid = (e: El | null | undefined, ns: string, name: string): El | null => kids(e, ns, name)[0] ?? null;
const path = (e: El | null | undefined, ...steps: [string, string][]): El | null => steps.reduce<El | null>((cur, [ns, n]) => kid(cur, ns, n), e ?? null);
const num = (e: El | null, attr: string, fallback = 0) => {
  const v = e?.getAttribute(attr);
  return v == null || v === "" ? fallback : Number(v);
};

/** Resolves a relative part name against the part that refers to it. */
function resolvePart(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}
const relsPath = (part: string) => {
  const i = part.lastIndexOf("/");
  return `${part.slice(0, i)}/_rels/${part.slice(i + 1)}.rels`;
};

export async function importPptx(bytes: Uint8Array): Promise<PptxImport> {
  const files = await readZip(bytes);
  const dec = new TextDecoder();
  const xml = (name: string): Document | null => {
    const b = files.get(name);
    return b ? new DOMParser().parseFromString(dec.decode(b), "application/xml") : null;
  };
  const rels = (part: string): Map<string, { target: string; type: string }> => {
    const doc = xml(relsPath(part));
    const out = new Map<string, { target: string; type: string }>();
    doc?.querySelectorAll("Relationship").forEach((r) => out.set(r.getAttribute("Id") ?? "", { target: resolvePart(part, r.getAttribute("Target") ?? ""), type: r.getAttribute("Type") ?? "" }));
    return out;
  };

  const pres = xml("ppt/presentation.xml");
  if (!pres) throw new Error("not a PowerPoint file (no ppt/presentation.xml)");
  const root = pres.documentElement;
  const sz = kid(root, NS.p, "sldSz");
  const cx = num(sz, "cx", 12192000);
  const cy = num(sz, "cy", 6858000);
  const k = WIDTH / cx; // slide units per EMU
  const H = Math.round(cy * k);
  const presRels = rels("ppt/presentation.xml");
  const slideParts = kids(kid(root, NS.p, "sldIdLst"), NS.p, "sldId")
    .map((s) => presRels.get(s.getAttributeNS(NS.r, "id") ?? "")?.target)
    .filter((t): t is string => !!t && files.has(t));

  // Theme: colours and fonts.
  const themePart = [...presRels.values()].find((r) => r.type.endsWith("/theme"))?.target ?? [...files.keys()].find((n) => /^ppt\/theme\/theme\d+\.xml$/.test(n));
  const themeDoc = themePart ? xml(themePart) : null;
  const scheme = new Map<string, string>();
  const clr = themeDoc?.getElementsByTagNameNS(NS.a, "clrScheme")[0];
  if (clr)
    for (const c of Array.from(clr.children)) {
      const v = kid(c, NS.a, "srgbClr")?.getAttribute("val") ?? kid(c, NS.a, "sysClr")?.getAttribute("lastClr");
      if (v) scheme.set(c.localName, `#${v.toLowerCase()}`);
    }
  const fontOf = (tag: string) => themeDoc?.getElementsByTagNameNS(NS.a, tag)[0]?.getElementsByTagNameNS(NS.a, "latin")[0]?.getAttribute("typeface") || "Inter";
  const theme: Theme = {
    colors: {
      bg: scheme.get("lt1") ?? "#ffffff",
      fg: scheme.get("dk1") ?? "#000000",
      accent: scheme.get("accent1") ?? "#4472c4",
      muted: scheme.get("dk2") ?? "#44546a",
      sun: scheme.get("accent2") ?? "#ed7d31",
      ...Object.fromEntries([3, 4, 5, 6].filter((i) => scheme.has(`accent${i}`)).map((i) => [`accent${i}`, scheme.get(`accent${i}`)!])),
    },
    fonts: { heading: fontOf("majorFont"), body: fontOf("minorFont") },
  };
  const themeRef: Record<string, string> = { bg1: "theme.bg", lt1: "theme.bg", tx1: "theme.fg", dk1: "theme.fg", accent1: "theme.accent", tx2: "theme.muted", dk2: "theme.muted", accent2: "theme.sun", accent3: "theme.accent3", accent4: "theme.accent4", accent5: "theme.accent5", accent6: "theme.accent6" };
  const schemeHex: Record<string, string | undefined> = { bg1: scheme.get("lt1"), tx1: scheme.get("dk1"), bg2: scheme.get("lt2"), tx2: scheme.get("dk2") };

  /** A colour from <a:solidFill> etc.: a theme reference when unmodified, otherwise hex. */
  const color = (holder: El | null): string | undefined => {
    if (!holder) return undefined;
    const srgb = kid(holder, NS.a, "srgbClr");
    const sch = kid(holder, NS.a, "schemeClr");
    const c = srgb ?? sch ?? kid(holder, NS.a, "sysClr") ?? kid(holder, NS.a, "prstClr");
    if (!c) return undefined;
    let hex = srgb ? `#${srgb.getAttribute("val")!.toLowerCase()}` : sch ? (schemeHex[sch.getAttribute("val")!] ?? scheme.get(sch.getAttribute("val")!)) : c.getAttribute("lastClr") ? `#${c.getAttribute("lastClr")!.toLowerCase()}` : undefined;
    const mods = Array.from(c.children);
    const alpha = mods.find((m) => m.localName === "alpha");
    if (sch && !mods.length && themeRef[sch.getAttribute("val")!] && theme.colors[themeRef[sch.getAttribute("val")!].slice(6)]) return themeRef[sch.getAttribute("val")!];
    if (!hex) return undefined;
    const lumMod = mods.find((m) => m.localName === "lumMod");
    const lumOff = mods.find((m) => m.localName === "lumOff");
    if (lumMod || lumOff) hex = adjustLum(hex, num(lumMod ?? null, "val", 100000) / 100000, num(lumOff ?? null, "val", 0) / 100000);
    if (alpha) hex += Math.round((num(alpha, "val", 100000) / 100000) * 255).toString(16).padStart(2, "0");
    return hex;
  };

  const assets = new Map<string, Uint8Array>();
  const skipped: Record<string, number> = {};
  const skip = (what: string) => (skipped[what] = (skipped[what] ?? 0) + 1);
  const slides: Slide[] = [];

  slideParts.forEach((part, si) => {
    const doc = xml(part)!;
    const sRels = rels(part);
    const layoutPart = [...sRels.values()].find((r) => r.type.endsWith("/slideLayout"))?.target;
    const layout = layoutPart ? xml(layoutPart) : null;
    const masterPart = layoutPart ? [...rels(layoutPart).values()].find((r) => r.type.endsWith("/slideMaster"))?.target : undefined;
    const master = masterPart ? xml(masterPart) : null;
    const objects: SlideObject[] = [];
    const used = new Set<string>();
    const fresh = (base: string) => {
      let n = 1;
      while (used.has(`${base}-${n}`)) n++;
      used.add(`${base}-${n}`);
      return `${base}-${n}`;
    };

    /** The placeholder of the same type/index on the layout or master, for inherited position and size. */
    const inheritedXfrm = (ph: El): El | null => {
      const type = ph.getAttribute("type") ?? "body";
      const idx = ph.getAttribute("idx");
      for (const d of [layout, master]) {
        if (!d) continue;
        for (const sp of Array.from(d.getElementsByTagNameNS(NS.p, "sp"))) {
          const p2 = path(sp, [NS.p, "nvSpPr"], [NS.p, "nvPr"], [NS.p, "ph"]);
          if (!p2) continue;
          const t2 = p2.getAttribute("type") ?? "body";
          if ((idx && p2.getAttribute("idx") === idx) || t2 === type || (type === "ctrTitle" && t2 === "title")) {
            const x = path(sp, [NS.p, "spPr"], [NS.a, "xfrm"]);
            if (x) return x;
          }
        }
      }
      return null;
    };

    type Box = { x: number; y: number; w: number; h: number; rot: number };
    const boxOf = (xfrm: El | null, map: (b: Box) => Box): Box | null => {
      if (!xfrm) return null;
      const off = kid(xfrm, NS.a, "off");
      const ext = kid(xfrm, NS.a, "ext");
      return map({ x: num(off, "x"), y: num(off, "y"), w: num(ext, "cx"), h: num(ext, "cy"), rot: num(xfrm, "rot") / 60000 });
    };
    const toUnits = (b: Box) => ({ x: round(b.x * k), y: round(b.y * k), w: Math.max(1, round(b.w * k)), h: Math.max(1, round(b.h * k)), ...(b.rot ? { rotation: round(b.rot) } : {}) });

    const textOf = (txBody: El, isTitle: boolean): { paras: Paragraph[]; anchor?: "middle" | "bottom" } => {
      const bodyPr = kid(txBody, NS.a, "bodyPr");
      const scale = num(kid(bodyPr, NS.a, "normAutofit"), "fontScale", 100000) / 100000;
      const anchor = bodyPr?.getAttribute("anchor");
      const paras: Paragraph[] = kids(txBody, NS.a, "p").map((p) => {
        const pPr = kid(p, NS.a, "pPr");
        const runs: Run[] = [];
        for (const r of Array.from(p.children)) {
          if (r.localName !== "r" && r.localName !== "fld" && r.localName !== "br") continue;
          if (r.localName === "br") {
            runs.push({ text: "\n" });
            continue;
          }
          const rPr = kid(r, NS.a, "rPr");
          const pt = num(rPr, "sz", 0) / 100 || (isTitle ? 40 : 24);
          const run: Run = { text: kid(r, NS.a, "t")?.textContent ?? "", size: round(pt * EMU_PER_PT * k * scale) };
          if (rPr?.getAttribute("b") === "1") run.weight = 700;
          if (rPr?.getAttribute("i") === "1") run.italic = true;
          if (rPr?.getAttribute("u") && rPr.getAttribute("u") !== "none") run.underline = true;
          const c = color(kid(rPr, NS.a, "solidFill"));
          if (c) run.color = c;
          if (isTitle) run.font = "theme.heading";
          runs.push(run);
        }
        const para: Paragraph = { runs: runs.length ? runs : [{ text: "", size: round((isTitle ? 40 : 24) * EMU_PER_PT * k) }] };
        const algn = pPr?.getAttribute("algn");
        if (algn === "ctr") para.align = "center";
        else if (algn === "r") para.align = "right";
        else if (algn === "just") para.align = "justify";
        if (kid(pPr, NS.a, "buChar")) para.bullet = "disc";
        else if (kid(pPr, NS.a, "buAutoNum")) para.bullet = "number";
        const lvl = num(pPr, "lvl", 0);
        if (lvl && para.bullet) para.level = Math.min(8, lvl);
        return para;
      });
      return { paras, anchor: anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : undefined };
    };

    const walk = (tree: El, map: (b: Box) => Box) => {
      for (const el of Array.from(tree.children)) {
        if (el.namespaceURI !== NS.p) continue;
        switch (el.localName) {
          case "sp":
          case "cxnSp": {
            const spPr = kid(el, NS.p, "spPr");
            const ph = path(el, [el.localName === "sp" ? NS.p : NS.p, el.localName === "sp" ? "nvSpPr" : "nvCxnSpPr"], [NS.p, "nvPr"], [NS.p, "ph"]);
            const box = boxOf(kid(spPr, NS.a, "xfrm") ?? (ph ? inheritedXfrm(ph) : null), map);
            if (!box) {
              skip("shape without position");
              break;
            }
            const u = toUnits(box);
            const prst = kid(spPr, NS.a, "prstGeom")?.getAttribute("prst") ?? (kid(spPr, NS.a, "custGeom") ? "custom" : "rect");
            // Shapes drawn with PowerPoint's default style carry their colours in <p:style>.
            const style = kid(el, NS.p, "style");
            const styleColor = (ref: string) => {
              const r = kid(style, NS.a, ref);
              return r && num(r, "idx") > 0 ? color(r) : undefined;
            };
            const fill = kid(spPr, NS.a, "noFill") ? undefined : (color(kid(spPr, NS.a, "solidFill")) ?? (kid(spPr, NS.a, "gradFill") || kid(spPr, NS.a, "blipFill") ? undefined : styleColor("fillRef")));
            const ln = kid(spPr, NS.a, "ln");
            const stroke = ln && kid(ln, NS.a, "noFill") ? undefined : (color(kid(ln, NS.a, "solidFill")) ?? styleColor("lnRef"));
            const strokeWidth = ln ? Math.max(1, round(num(ln, "w", 12700) * k)) : undefined;
            if (el.localName === "cxnSp" || prst === "line" || prst.includes("Connector")) {
              const flipV = kid(spPr, NS.a, "xfrm")?.getAttribute("flipV") === "1";
              objects.push({ id: fresh("line"), type: "path", ...u, d: flipV ? "M0 100 L100 0" : "M0 0 L100 100", stroke: stroke ?? "theme.fg", strokeWidth: strokeWidth ?? 2 });
              break;
            }
            if (fill || stroke) {
              if (prst === "ellipse") objects.push({ id: fresh("ellipse"), type: "ellipse", ...u, ...(fill ? { fill } : {}), ...(stroke ? { stroke, strokeWidth } : {}) });
              else if (prst === "rect" || prst === "roundRect" || ph) {
                // Corner size: the "adj" guide ("val 16667" = 16.667 % of the shorter side), default 16.667 %.
                const adj = /val (\d+)/.exec(kid(kid(spPr, NS.a, "prstGeom"), NS.a, "avLst")?.getElementsByTagNameNS(NS.a, "gd")[0]?.getAttribute("fmla") ?? "");
                const radius = prst === "roundRect" ? round(Math.min(u.w, u.h) * (adj ? Number(adj[1]) / 100000 : 0.16667)) : 0;
                objects.push({ id: fresh("rect"), type: "rect", ...u, ...(radius ? { radius } : {}), ...(fill ? { fill } : {}), ...(stroke ? { stroke, strokeWidth } : {}) });
              } else skip(`shape (${prst === "custom" ? "freeform" : prst})`);
            }
            const txBody = kid(el, NS.p, "txBody");
            if (txBody && txBody.textContent?.trim()) {
              const type = ph?.getAttribute("type");
              const isTitle = type === "title" || type === "ctrTitle";
              const { paras, anchor } = textOf(txBody, isTitle);
              // Body placeholders get bullets from the master unless a paragraph turns them off.
              if (ph && !["title", "ctrTitle", "subTitle", "dt", "ftr", "sldNum"].includes(type ?? "body"))
                kids(txBody, NS.a, "p").forEach((p, i) => {
                  if (!paras[i].bullet && !kid(kid(p, NS.a, "pPr"), NS.a, "buNone") && paras[i].runs.some((r) => r.text.trim())) {
                    paras[i].bullet = "disc";
                    const lvl = num(kid(p, NS.a, "pPr"), "lvl", 0);
                    if (lvl) paras[i].level = Math.min(8, lvl);
                  }
                });
              // PowerPoint insets text 0.1" left/right and 0.05" top/bottom.
              const ix = round(91440 * k);
              const iy = round(45720 * k);
              objects.push({ id: fresh(isTitle ? "title" : "text"), type: "text", x: u.x + ix, y: u.y + iy, w: Math.max(1, u.w - 2 * ix), h: Math.max(1, u.h - 2 * iy), ...(u.rotation ? { rotation: u.rotation } : {}), text: paras, ...(anchor ? { verticalAlign: anchor } : {}) });
            }
            break;
          }
          case "pic": {
            const blip = path(el, [NS.p, "blipFill"], [NS.a, "blip"]);
            const rel = sRels.get(blip?.getAttributeNS(NS.r, "embed") ?? "");
            const data = rel ? files.get(rel.target) : undefined;
            const box = boxOf(path(el, [NS.p, "spPr"], [NS.a, "xfrm"]), map);
            if (!data || !box || !/\.(png|jpe?g|gif|webp|svg)$/i.test(rel!.target)) {
              skip(rel && /\.(emf|wmf|tiff?)$/i.test(rel.target) ? "picture (EMF/WMF/TIFF)" : "picture");
              break;
            }
            const name = `assets/${rel!.target.split("/").pop()!.toLowerCase()}`;
            assets.set(name, data);
            const src = path(el, [NS.p, "blipFill"], [NS.a, "srcRect"]);
            const l = num(src, "l") / 100000;
            const t = num(src, "t") / 100000;
            const r = num(src, "r") / 100000;
            const b = num(src, "b") / 100000;
            const crop = src && (l || t || r || b) ? { x: clamp01(l), y: clamp01(t), w: Math.max(0.001, Math.min(1 - l, 1 - l - r)), h: Math.max(0.001, Math.min(1 - t, 1 - t - b)) } : undefined;
            objects.push({ id: fresh("image"), type: "image", ...toUnits(box), src: name, ...(crop ? { crop } : {}) });
            break;
          }
          case "graphicFrame": {
            const tbl = el.getElementsByTagNameNS(NS.a, "tbl")[0];
            const box = boxOf(kid(el, NS.p, "xfrm"), map);
            if (!tbl || !box) {
              const uri = el.getElementsByTagNameNS(NS.a, "graphicData")[0]?.getAttribute("uri") ?? "";
              skip(uri.includes("chart") ? "chart" : uri.includes("diagram") ? "SmartArt" : "embedded object");
              break;
            }
            const rows = kids(tbl, NS.a, "tr")
              .slice(0, 200)
              .map((tr) => kids(tr, NS.a, "tc").slice(0, 30).map((tc) => (kid(tc, NS.a, "txBody") ? kids(kid(tc, NS.a, "txBody"), NS.a, "p").map((p) => p.textContent ?? "").join("\n").slice(0, 1000) : "")));
            const firstRun = tbl.getElementsByTagNameNS(NS.a, "rPr")[0];
            const fontSize = firstRun?.getAttribute("sz") ? round((num(firstRun, "sz") / 100) * EMU_PER_PT * k) : undefined;
            if (rows.length) objects.push({ id: fresh("table"), type: "table", ...toUnits(box), rows: rows as [string[], ...string[][]], ...(fontSize ? { fontSize } : {}) });
            break;
          }
          case "grpSp": {
            // Flatten: map the group's child coordinate space onto its box.
            const x = path(el, [NS.p, "grpSpPr"], [NS.a, "xfrm"]);
            const off = kid(x, NS.a, "off");
            const ext = kid(x, NS.a, "ext");
            const chOff = kid(x, NS.a, "chOff");
            const chExt = kid(x, NS.a, "chExt");
            const sx = num(chExt, "cx", 1) ? num(ext, "cx", 1) / num(chExt, "cx", 1) : 1;
            const sy = num(chExt, "cy", 1) ? num(ext, "cy", 1) / num(chExt, "cy", 1) : 1;
            walk(el, (b) => map({ x: num(off, "x") + (b.x - num(chOff, "x")) * sx, y: num(off, "y") + (b.y - num(chOff, "y")) * sy, w: b.w * sx, h: b.h * sy, rot: b.rot }));
            break;
          }
          case "nvGrpSpPr":
          case "grpSpPr":
            break;
          default:
            skip(el.localName);
        }
      }
    };
    const spTree = path(doc.documentElement, [NS.p, "cSld"], [NS.p, "spTree"]);
    if (spTree) walk(spTree, (b) => b);

    const slide: Slide = { id: `s${si + 1}`, objects };
    const bg = color(path(doc.documentElement, [NS.p, "cSld"], [NS.p, "bg"], [NS.p, "bgPr"], [NS.a, "solidFill"]));
    if (bg) slide.background = bg;
    const notesPart = [...sRels.values()].find((r) => r.type.endsWith("/notesSlide"))?.target;
    const notesDoc = notesPart ? xml(notesPart) : null;
    if (notesDoc) {
      const body = Array.from(notesDoc.getElementsByTagNameNS(NS.p, "sp")).find((sp) => path(sp, [NS.p, "nvSpPr"], [NS.p, "nvPr"], [NS.p, "ph"])?.getAttribute("type") === "body");
      const text = body ? kids(kid(body, NS.p, "txBody"), NS.a, "p").map((p) => p.textContent ?? "").join("\n").trim() : "";
      if (text) slide.notes = text;
    }
    slides.push(slide);
  });

  if (!slides.length) slides.push({ id: "s1", objects: [] });
  const deck: Deck = { format: "deck/0.1", size: { w: WIDTH, h: H }, theme, slides: slides as Deck["slides"] };
  return { json: JSON.stringify(deck, null, 2), assets, skipped, slides: slideParts.length };
}

const round = (v: number) => Math.round(v * 100) / 100;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Applies PowerPoint's lumMod / lumOff (lightness in HSL) to a hex colour. */
function adjustLum(hex: string, mod: number, off: number): string {
  const n = parseInt(hex.slice(1, 7), 16);
  let r = ((n >> 16) & 255) / 255;
  let g = ((n >> 8) & 255) / 255;
  let b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  let l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = clamp01(l * mod + off);
  const f = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) r = g = b = l;
  else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = f(p, q, h + 1 / 3);
    g = f(p, q, h);
    b = f(p, q, h - 1 / 3);
  }
  return "#" + [r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}
