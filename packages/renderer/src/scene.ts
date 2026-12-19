// Draws slides with CanvasKit.
//
// Every object is drawn in its own local frame: translate to the box centre,
// rotate, translate back to the box's top-left. Group children are drawn
// inside their group's frame, so nesting composes naturally.
import type { Canvas, CanvasKit, Paint, Paragraph as CkParagraph, Path as CkPath, TextAlign } from "canvaskit-wasm";
import type { Ambient, Deck, Paragraph, Run, Slide, SlideObject, Theme } from "@deck/core-wasm";
import type { Fx } from "./animation";
import { AmbientPainter } from "./ambient";
import { resolveColor, resolveFont, type RGBA } from "./color";
import { FALLBACK_FAMILY, type Fonts } from "./fonts";
import type { ImageStore } from "./images";
import { bulletLabels, paragraphIndents } from "./paragraph";

interface PathEntry {
  key: string;
  path: CkPath | null;
}
interface TextEntry {
  key: string;
  /** Laid-out paragraphs (and bullets) with their offsets in the box. */
  paras: { p: CkParagraph; x: number; y: number }[];
  height: number;
}

export interface DrawOptions {
  /** Objects not to draw. */
  skip?: Set<string>;
  /**
   * How to draw video and embed objects: "skip" when a DOM overlay shows them
   * (editor, presenter); "poster" to draw their poster / fallback image instead
   * (thumbnails, PNG export).
   */
  media?: "skip" | "poster";
  /** Per-object animation effects (top-level ids). */
  fx?: Map<string, Fx>;
  /**
   * Width to lay text out at, per top-level text object; the text is then
   * scaled to the object's actual box. Used by morphs so text scales smoothly
   * instead of re-wrapping (and re-laying out) every frame.
   */
  textWidths?: Map<string, number>;
  /** Seconds, for moving backgrounds (`ambient`); they're drawn still when omitted. */
  time?: number;
}

/** What to draw: a slide, or a computed frame such as a morph step. */
export interface Scene {
  /** Scope for per-object caches (e.g. the slide id). */
  key: string;
  /** Background colour value (hex or theme reference). */
  background: string;
  objects: SlideObject[];
  /** Moving background shapes, drawn between the background and the objects. */
  ambient?: Ambient;
}

const MAX_CACHE = 4000;

export class SlideRenderer {
  private fill: Paint;
  private stroke: Paint;
  private layerPaint: Paint;
  private imagePaint: Paint;
  private paths = new Map<string, PathEntry>();
  private texts = new Map<string, TextEntry>();
  /** Cache key part for the current theme (computed once per scene). */
  private themeKey = "";

  constructor(
    private ck: CanvasKit,
    private fonts: Fonts,
    public images: ImageStore | null = null,
  ) {
    this.fill = new ck.Paint();
    this.fill.setAntiAlias(true);
    this.fill.setStyle(ck.PaintStyle.Fill);
    this.stroke = new ck.Paint();
    this.stroke.setAntiAlias(true);
    this.stroke.setStyle(ck.PaintStyle.Stroke);
    this.stroke.setStrokeJoin(ck.StrokeJoin.Round);
    this.layerPaint = new ck.Paint();
    this.imagePaint = new ck.Paint();
    this.imagePaint.setAntiAlias(true);
    this.ambient = new AmbientPainter(ck);
  }

  private ambient: AmbientPainter;

  /** Draws a slide in slide coordinates (the caller sets up the view transform). */
  drawSlide(canvas: Canvas, deck: Deck, slide: Slide, opts: DrawOptions = {}): void {
    this.drawScene(canvas, deck, { key: slide.id, background: slide.background ?? "theme.bg", objects: slide.objects, ambient: slide.ambient }, opts);
  }

  /** Draws any scene: background over the whole slide, then the objects. */
  drawScene(canvas: Canvas, deck: Deck, scene: Scene, opts: DrawOptions = {}): void {
    const { theme, size } = deck;
    this.themeKey = JSON.stringify(theme);
    this.setColor(this.fill, resolveColor(scene.background, theme), 1);
    canvas.drawRect(this.ck.LTRBRect(0, 0, size.w, size.h), this.fill);
    if (scene.ambient) this.ambient.draw(canvas, scene.ambient, theme, size.w, size.h, opts.time ?? 0);
    this.drawObjects(canvas, theme, scene.key, scene.objects, opts);
    this.trimCaches();
  }

  /** Draws objects only (no background), e.g. to layer a slide over another. */
  drawObjects(canvas: Canvas, theme: Theme, key: string, objects: SlideObject[], opts: DrawOptions = {}): void {
    if (!this.themeKey) this.themeKey = JSON.stringify(theme);
    for (const o of objects) this.drawObject(canvas, theme, `${key}/`, o, 1, opts, opts.fx?.get(o.id));
  }

  private drawObject(canvas: Canvas, theme: Theme, scope: string, o: SlideObject, alpha: number, opts: DrawOptions, fx?: Fx): void {
    if (o.hidden || opts.skip?.has(o.id)) return;
    const isMedia = o.type === "video" || o.type === "embed";
    if (isMedia && opts.media !== "poster") return;
    const opacity = alpha * (o.opacity ?? 1) * (fx?.alpha ?? 1);
    if (opacity <= 0 || (fx && fx.reveal <= 0)) return;
    const { ck } = this;
    canvas.save();
    // Local frame: rotate (and scale, for effects) about the box centre, origin at the box's top-left.
    canvas.translate(o.x + o.w / 2 + (fx?.dx ?? 0), o.y + o.h / 2 + (fx?.dy ?? 0));
    const rot = (o.rotation ?? 0) + (fx?.rotate ?? 0);
    if (rot) canvas.rotate(rot, 0, 0);
    if (fx && fx.scale !== 1) canvas.scale(fx.scale, fx.scale);
    canvas.translate(-o.w / 2, -o.h / 2);
    if (fx && fx.reveal < 1) canvas.clipRect(ck.LTRBRect(-1e5, -1e5, o.w * fx.reveal, 1e5), ck.ClipOp.Intersect, true);
    const key = scope + o.id;

    switch (o.type) {
      case "rect": {
        // Radius is clamped to half the shorter side (a pill at most).
        const rr = this.rrect(o.w, o.h, o.radius ?? 0);
        if (o.fill) canvas.drawRRect(rr, this.setColor(this.fill, resolveColor(o.fill, theme), opacity));
        if (o.stroke && (o.strokeWidth ?? 1) > 0) canvas.drawRRect(rr, this.setStroke(resolveColor(o.stroke, theme), o.strokeWidth ?? 1, opacity));
        break;
      }
      case "ellipse": {
        const r = ck.LTRBRect(0, 0, o.w, o.h);
        if (o.fill) canvas.drawOval(r, this.setColor(this.fill, resolveColor(o.fill, theme), opacity));
        if (o.stroke && (o.strokeWidth ?? 1) > 0) canvas.drawOval(r, this.setStroke(resolveColor(o.stroke, theme), o.strokeWidth ?? 1, opacity));
        break;
      }
      case "path": {
        const path = this.scaledPath(key, o.d, o.w, o.h);
        if (path) {
          if (o.fill) canvas.drawPath(path, this.setColor(this.fill, resolveColor(o.fill, theme), opacity));
          if (o.stroke && (o.strokeWidth ?? 1) > 0) canvas.drawPath(path, this.setStroke(resolveColor(o.stroke, theme), o.strokeWidth ?? 1, opacity));
        }
        break;
      }
      case "text": {
        // Lay out at the given width (morphs) and scale to the box, or at the box width.
        const lw = opts.textWidths?.get(o.id) ?? o.w;
        const k = lw > 0 ? o.w / lw : 1;
        const t = this.textLayout(key, o.text, lw, theme);
        const h = o.h / k; // box height in layout units
        const va = o.verticalAlign ?? "top";
        const dy = va === "middle" ? (h - t.height) / 2 : va === "bottom" ? h - t.height : 0;
        if (opacity < 1) this.saveAlphaLayer(canvas, opacity);
        if (k !== 1) canvas.scale(k, k);
        for (const { p, x, y } of t.paras) canvas.drawParagraph(p, x, dy + y);
        if (opacity < 1) canvas.restore();
        break;
      }
      case "image":
        this.drawImage(canvas, o.src, o.w, o.h, o.radius ?? 0, o.crop, opacity);
        break;
      case "video":
        if (o.poster) this.drawImage(canvas, o.poster, o.w, o.h, 0, undefined, opacity);
        else this.placeholder(canvas, o.w, o.h, opacity, true);
        break;
      case "embed":
        if (o.fallbackImage) this.drawImage(canvas, o.fallbackImage, o.w, o.h, 0, undefined, opacity);
        else this.placeholder(canvas, o.w, o.h, opacity, false);
        break;
      case "table":
        if (opacity < 1) this.saveAlphaLayer(canvas, opacity);
        this.drawTable(canvas, theme, key, o);
        if (opacity < 1) canvas.restore();
        break;
      case "group": {
        // A layer so overlapping children fade as one.
        if (opacity < 1) this.saveAlphaLayer(canvas, opacity);
        for (const c of o.children) this.drawObject(canvas, theme, scope, c, 1, opts);
        if (opacity < 1) canvas.restore();
        break;
      }
    }
    canvas.restore();
  }

  /**
   * A table: equal rows and columns filling the box, a tinted header row, light banding, grid
   * lines, and numbers right-aligned. Each cell's text is laid out once and cached.
   */
  private drawTable(canvas: Canvas, theme: Theme, key: string, o: Extract<SlideObject, { type: "table" }>) {
    const { ck } = this;
    const rows = o.rows;
    const nr = rows.length;
    const nc = Math.max(1, ...rows.map((r) => r.length));
    const cw = o.w / nc;
    const rh = o.h / nr;
    const header = o.header !== false;
    const size = o.fontSize ?? 28;
    const color = o.textColor ?? "theme.fg";
    const frame = this.rrect(o.w, o.h, o.radius ?? 0);
    canvas.save();
    canvas.clipRRect(frame, ck.ClipOp.Intersect, true);
    const fg = resolveColor("theme.fg", theme);
    // Banding on every other body row, and the header tint.
    for (let r = header ? 1 : 0; r < nr; r++) if ((r - (header ? 1 : 0)) % 2 === 1) canvas.drawRect(ck.XYWHRect(0, r * rh, o.w, rh), this.setColor(this.fill, [fg[0], fg[1], fg[2], 0.05], 1));
    if (header) {
      const hc = resolveColor(o.fill ?? "theme.accent", theme);
      canvas.drawRect(ck.XYWHRect(0, 0, o.w, rh), this.setColor(this.fill, [hc[0], hc[1], hc[2], o.fill ? hc[3] : 0.28], 1));
    } else if (o.fill) canvas.drawRect(ck.XYWHRect(0, 0, o.w, o.h), this.setColor(this.fill, resolveColor(o.fill, theme), 1));
    const pad = Math.min(size * 0.5, cw * 0.1);
    const numeric = /^[\s(+−-]*[$€£¥]?\s*[\d.,\s]+%?\)?\s*(kr|NOK|USD|EUR|%)?\s*$/i;
    for (let r = 0; r < nr; r++)
      for (let c = 0; c < nc; c++) {
        const text = rows[r][c] ?? "";
        if (!text) continue;
        const align = numeric.test(text) && !(header && r === 0) ? "right" : "left";
        const t = this.textLayout(`${key}#${r},${c}`, [{ align, runs: [{ text, size, color, ...(header && r === 0 ? { weight: 600 } : {}) }] }], Math.max(1, cw - 2 * pad), theme);
        canvas.save();
        canvas.clipRect(ck.XYWHRect(c * cw, r * rh, cw, rh), ck.ClipOp.Intersect, true);
        const dy = r * rh + Math.max(0, (rh - t.height) / 2);
        for (const { p, x, y } of t.paras) canvas.drawParagraph(p, c * cw + pad + x, dy + y);
        canvas.restore();
      }
    canvas.restore();
    // Grid lines and frame.
    const sw = o.strokeWidth ?? 1;
    if (sw > 0) {
      const sc = resolveColor(o.stroke ?? "theme.muted", theme);
      const paint = this.setStroke([sc[0], sc[1], sc[2], o.stroke ? sc[3] : 0.5], sw, 1);
      for (let r = 1; r < nr; r++) canvas.drawLine(0, r * rh, o.w, r * rh, paint);
      for (let c = 1; c < nc; c++) canvas.drawLine(c * cw, 0, c * cw, o.h, paint);
      canvas.drawRRect(frame, paint);
    }
  }

  private rrect(w: number, h: number, radius: number) {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    return this.ck.RRectXY(this.ck.LTRBRect(0, 0, w, h), r, r);
  }

  /** Draws an image stretched to (w, h), showing only the crop region (fractions of the source). */
  private drawImage(canvas: Canvas, src: string, w: number, h: number, radius: number, crop: { x: number; y: number; w: number; h: number } | undefined, opacity: number) {
    const { ck } = this;
    const img = this.images?.get(src) ?? null;
    if (!img) return this.placeholder(canvas, w, h, opacity, false, this.images?.failed(src));
    const iw = img.width();
    const ih = img.height();
    const c = crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const srcRect = ck.XYWHRect(c.x * iw, c.y * ih, Math.max(1e-3, c.w * iw), Math.max(1e-3, c.h * ih));
    const clipped = radius > 0;
    if (clipped) {
      canvas.save();
      canvas.clipRRect(this.rrect(w, h, radius), ck.ClipOp.Intersect, true);
    }
    this.imagePaint.setAlphaf(opacity);
    canvas.drawImageRectOptions(img, srcRect, ck.LTRBRect(0, 0, w, h), ck.FilterMode.Linear, ck.MipmapMode.Linear, this.imagePaint);
    if (clipped) canvas.restore();
  }

  /** A neutral box with a cross (or a play triangle for video) while media is missing or loading. */
  private placeholder(canvas: Canvas, w: number, h: number, opacity: number, video: boolean, failed = false) {
    const { ck } = this;
    const r = ck.LTRBRect(0, 0, w, h);
    canvas.drawRect(r, this.setColor(this.fill, failed ? [0.6, 0.25, 0.3, 0.45] : [0.5, 0.55, 0.6, 0.35], opacity));
    canvas.drawRect(r, this.setStroke([0.8, 0.85, 0.9, 1], 2, opacity));
    if (video) {
      const s = Math.min(w, h) * 0.2;
      const b = new ck.PathBuilder();
      b.moveTo(w / 2 - s * 0.6, h / 2 - s);
      b.lineTo(w / 2 + s, h / 2);
      b.lineTo(w / 2 - s * 0.6, h / 2 + s);
      b.close();
      const p = b.detachAndDelete();
      canvas.drawPath(p, this.setColor(this.fill, [0.9, 0.92, 0.95, 0.9], opacity));
      p.delete();
    } else {
      canvas.drawLine(0, 0, w, h, this.stroke);
      canvas.drawLine(w, 0, 0, h, this.stroke);
    }
  }

  private saveAlphaLayer(canvas: Canvas, alpha: number) {
    this.layerPaint.setAlphaf(alpha);
    canvas.saveLayer(this.layerPaint);
  }

  private setColor(p: Paint, c: RGBA, alpha: number): Paint {
    p.setColorComponents(c[0], c[1], c[2], c[3] * alpha);
    return p;
  }

  private setStroke(c: RGBA, width: number, alpha: number): Paint {
    this.stroke.setStrokeWidth(width);
    return this.setColor(this.stroke, c, alpha);
  }

  /** The path's 0–100 box stretched to (w, h). Cached per object until d/w/h change. */
  private scaledPath(key: string, d: string, w: number, h: number): CkPath | null {
    const k = `${d}|${w}|${h}`;
    const hit = this.paths.get(key);
    if (hit?.key === k) return hit.path;
    hit?.path?.delete();
    const base = this.ck.Path.MakeFromSVGString(d);
    let path: CkPath | null = null;
    if (base) {
      const b = new this.ck.PathBuilder(base);
      b.transform(this.ck.Matrix.scaled(w / 100, h / 100));
      path = b.detachAndDelete();
      base.delete();
    }
    this.paths.set(key, { key: k, path });
    return path;
  }

  /** Lays out paragraphs to the box width. Cached per object until text/width/theme change. */
  private textLayout(key: string, text: Paragraph[], width: number, theme: Theme): TextEntry {
    const k = `${width}|${JSON.stringify(text)}|${this.themeKey || JSON.stringify(theme)}`;
    const hit = this.texts.get(key);
    if (hit?.key === k) return hit;
    hit?.paras.forEach(({ p }) => p.delete());
    const { ck } = this;
    const paras: TextEntry["paras"] = [];
    const labels = bulletLabels(text);
    const align = { left: ck.TextAlign.Left, center: ck.TextAlign.Center, right: ck.TextAlign.Right, justify: ck.TextAlign.Justify };
    const textStyle = (run: Run, para: Paragraph) => {
      const family = resolveFont(run.font, theme);
      const weight = run.weight ?? 400;
      const c = resolveColor(run.color ?? "theme.fg", theme);
      return new ck.TextStyle({
        fontFamilies: this.fonts.families.has(family) ? [family, FALLBACK_FAMILY] : [FALLBACK_FAMILY],
        fontSize: run.size ?? 32,
        fontStyle: { weight: { value: weight }, slant: run.italic ? ck.FontSlant.Italic : ck.FontSlant.Upright },
        // Variable fonts: drive the weight axis directly.
        fontVariations: [{ axis: "wght", value: weight }],
        heightMultiplier: para.lineHeight ?? 1.2,
        halfLeading: true,
        decoration: run.underline ? ck.UnderlineDecoration : ck.NoDecoration,
        color: ck.Color4f(c[0], c[1], c[2], c[3]),
      });
    };
    const build = (para: Paragraph, runs: Run[], textAlign: TextAlign, w: number) => {
      // The paragraph's default style is its first run's, so an empty line is as tall as its text would be.
      const style = new ck.ParagraphStyle({ textAlign, textStyle: textStyle(runs[0], para) });
      const b = ck.ParagraphBuilder.MakeFromFontProvider(style, this.fonts.provider);
      for (const run of runs) {
        b.pushStyle(textStyle(run, para));
        b.addText(run.text);
        b.pop();
      }
      const p = b.build();
      b.delete();
      p.layout(Math.max(1, w));
      return p;
    };
    let y = 0;
    text.forEach((para, i) => {
      y += para.spaceBefore ?? 0;
      const { textX, bulletX } = paragraphIndents(para);
      const runs = para.runs.length ? para.runs : [{ text: "" }];
      const p = build(para, runs, align[para.align ?? "left"], width - textX);
      paras.push({ p, x: textX, y });
      const label = labels[i];
      if (label) {
        // The bullet takes the first run's look (font, size, colour), at regular weight.
        const first = runs[0];
        paras.push({ p: build(para, [{ ...first, text: label, weight: 400, italic: false, underline: false }], ck.TextAlign.Left, 1e4), x: bulletX, y });
      }
      y += p.getHeight() + (para.spaceAfter ?? 0);
    });
    const entry = { key: k, paras, height: y };
    this.texts.set(key, entry);
    return entry;
  }

  private trimCaches() {
    if (this.paths.size > MAX_CACHE) {
      this.paths.forEach((e) => e.path?.delete());
      this.paths.clear();
    }
    if (this.texts.size > MAX_CACHE) {
      this.texts.forEach((e) => e.paras.forEach(({ p }) => p.delete()));
      this.texts.clear();
    }
  }

  dispose(): void {
    this.paths.forEach((e) => e.path?.delete());
    this.texts.forEach((e) => e.paras.forEach(({ p }) => p.delete()));
    this.paths.clear();
    this.texts.clear();
    this.fill.delete();
    this.stroke.delete();
    this.layerPaint.delete();
    this.imagePaint.delete();
    this.ambient.dispose();
  }
}
