// Draws slides with CanvasKit.
//
// Every object is drawn in its own local frame: translate to the box centre,
// rotate, translate back to the box's top-left. Group children are drawn
// inside their group's frame, so nesting composes naturally.
import type { Canvas, CanvasKit, Paint, Paragraph as CkParagraph, Path as CkPath } from "canvaskit-wasm";
import type { Deck, Paragraph, Slide, SlideObject, Theme } from "@deck/core-wasm";
import { resolveColor, resolveFont, type RGBA } from "./color";
import { FALLBACK_FAMILY, type Fonts } from "./fonts";

interface PathEntry {
  key: string;
  path: CkPath | null;
}
interface TextEntry {
  key: string;
  paras: { p: CkParagraph; y: number }[];
  height: number;
}

/** Per-object overrides applied at draw time without touching the document (used by morph later). */
export interface DrawOptions {
  /** Objects not to draw (e.g. ones rendered by the DOM overlay). */
  skip?: Set<string>;
}

const MAX_CACHE = 4000;

export class SlideRenderer {
  private fill: Paint;
  private stroke: Paint;
  private layerPaint: Paint;
  private paths = new Map<string, PathEntry>();
  private texts = new Map<string, TextEntry>();

  constructor(
    private ck: CanvasKit,
    private fonts: Fonts,
  ) {
    this.fill = new ck.Paint();
    this.fill.setAntiAlias(true);
    this.fill.setStyle(ck.PaintStyle.Fill);
    this.stroke = new ck.Paint();
    this.stroke.setAntiAlias(true);
    this.stroke.setStyle(ck.PaintStyle.Stroke);
    this.stroke.setStrokeJoin(ck.StrokeJoin.Round);
    this.layerPaint = new ck.Paint();
  }

  /** Draws a slide in slide coordinates (the caller sets up the view transform). */
  drawSlide(canvas: Canvas, deck: Deck, slide: Slide, opts: DrawOptions = {}): void {
    const { theme, size } = deck;
    this.setColor(this.fill, resolveColor(slide.background ?? "theme.bg", theme), 1);
    canvas.drawRect(this.ck.LTRBRect(0, 0, size.w, size.h), this.fill);
    for (const o of slide.objects) this.drawObject(canvas, theme, `${slide.id}/`, o, 1, opts);
    this.trimCaches();
  }

  private drawObject(canvas: Canvas, theme: Theme, scope: string, o: SlideObject, alpha: number, opts: DrawOptions): void {
    if (o.hidden || opts.skip?.has(o.id)) return;
    const opacity = alpha * (o.opacity ?? 1);
    if (opacity <= 0) return;
    const { ck } = this;
    canvas.save();
    // Local frame: rotate about the box centre, origin at the box's top-left.
    canvas.translate(o.x + o.w / 2, o.y + o.h / 2);
    if (o.rotation) canvas.rotate(o.rotation, 0, 0);
    canvas.translate(-o.w / 2, -o.h / 2);
    const key = scope + o.id;

    switch (o.type) {
      case "rect": {
        // Radius is clamped to half the shorter side (a pill at most).
        const r = Math.min(o.radius ?? 0, o.w / 2, o.h / 2);
        const rr = ck.RRectXY(ck.LTRBRect(0, 0, o.w, o.h), r, r);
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
        const t = this.textLayout(key, o.text, o.w, theme);
        const va = o.verticalAlign ?? "top";
        const dy = va === "middle" ? (o.h - t.height) / 2 : va === "bottom" ? o.h - t.height : 0;
        if (opacity < 1) this.saveAlphaLayer(canvas, opacity);
        for (const { p, y } of t.paras) canvas.drawParagraph(p, 0, dy + y);
        if (opacity < 1) canvas.restore();
        break;
      }
      case "group": {
        // A layer so overlapping children fade as one.
        if (opacity < 1) this.saveAlphaLayer(canvas, opacity);
        for (const c of o.children) this.drawObject(canvas, theme, scope, c, 1, opts);
        if (opacity < 1) canvas.restore();
        break;
      }
      default: {
        // image / video / embed arrive in M2: draw a labelled placeholder.
        const r = ck.LTRBRect(0, 0, o.w, o.h);
        canvas.drawRect(r, this.setColor(this.fill, [0.5, 0.55, 0.6, 0.35], opacity));
        canvas.drawRect(r, this.setStroke([0.8, 0.85, 0.9, 1], 2, opacity));
        canvas.drawLine(0, 0, o.w, o.h, this.stroke);
        canvas.drawLine(o.w, 0, 0, o.h, this.stroke);
      }
    }
    canvas.restore();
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
    const k = `${width}|${JSON.stringify(text)}|${JSON.stringify(theme)}`;
    const hit = this.texts.get(key);
    if (hit?.key === k) return hit;
    hit?.paras.forEach(({ p }) => p.delete());
    const { ck } = this;
    const paras: TextEntry["paras"] = [];
    let y = 0;
    for (const para of text) {
      y += para.spaceBefore ?? 0;
      const style = new ck.ParagraphStyle({
        textAlign: { left: ck.TextAlign.Left, center: ck.TextAlign.Center, right: ck.TextAlign.Right, justify: ck.TextAlign.Justify }[para.align ?? "left"],
        textStyle: { fontFamilies: [FALLBACK_FAMILY], fontSize: 32 },
      });
      const b = ck.ParagraphBuilder.MakeFromFontProvider(style, this.fonts.provider);
      const runs = para.runs.length ? para.runs : [{ text: "" }];
      for (const run of runs) {
        const family = resolveFont(run.font, theme);
        const weight = run.weight ?? 400;
        const c = resolveColor(run.color ?? "theme.fg", theme);
        b.pushStyle(
          new ck.TextStyle({
            fontFamilies: this.fonts.families.has(family) ? [family, FALLBACK_FAMILY] : [FALLBACK_FAMILY],
            fontSize: run.size ?? 32,
            fontStyle: { weight: { value: weight }, slant: run.italic ? ck.FontSlant.Italic : ck.FontSlant.Upright },
            // Variable fonts: drive the weight axis directly.
            fontVariations: [{ axis: "wght", value: weight }],
            heightMultiplier: para.lineHeight ?? 1.2,
            halfLeading: true,
            decoration: run.underline ? ck.UnderlineDecoration : ck.NoDecoration,
            color: ck.Color4f(c[0], c[1], c[2], c[3]),
          }),
        );
        b.addText(run.text);
        b.pop();
      }
      const p = b.build();
      b.delete();
      p.layout(Math.max(1, width));
      paras.push({ p, y });
      y += p.getHeight() + (para.spaceAfter ?? 0);
    }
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
  }
}
