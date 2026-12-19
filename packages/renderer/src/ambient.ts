// Moving backgrounds: soft shapes drifting slowly behind a slide's objects.
// Deterministic (a function of time), cheap (one cached gradient shader per
// colour, a few circles), and drawn still at t = 0 in the editor.
import type { Canvas, CanvasKit, Paint, Shader } from "canvaskit-wasm";
import type { Ambient, Theme } from "@deck/core-wasm";
import { resolveColor } from "./color";

const rand = (i: number, k: number) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

export class AmbientPainter {
  private paint: Paint;
  private shaders = new Map<string, Shader>();

  constructor(private ck: CanvasKit) {
    this.paint = new ck.Paint();
    this.paint.setAntiAlias(true);
  }

  /** A radial gradient of radius 1 at the origin: the colour fading to transparent. */
  private shader(rgb: [number, number, number]): Shader {
    const key = rgb.join(",");
    let s = this.shaders.get(key);
    if (!s) {
      const { ck } = this;
      s = ck.Shader.MakeRadialGradient([0, 0], 1, [ck.Color4f(rgb[0], rgb[1], rgb[2], 1), ck.Color4f(rgb[0], rgb[1], rgb[2], 0.35), ck.Color4f(rgb[0], rgb[1], rgb[2], 0)], [0, 0.45, 1], ck.TileMode.Clamp);
      if (this.shaders.size > 32) this.dispose(false);
      this.shaders.set(key, s);
    }
    return s;
  }

  /** Draws the ambient layer for a slide of size w × h at time t (seconds). */
  draw(canvas: Canvas, a: Ambient, theme: Theme, w: number, h: number, t: number): void {
    const [r, g, b] = resolveColor(a.color ?? "theme.accent", theme);
    const [fr, fg, fb] = resolveColor("theme.fg", theme);
    const count = Math.max(1, Math.min(40, a.count ?? 12));
    const speed = a.speed ?? 1;
    const main = this.shader([r, g, b]);
    const soft = this.shader([fr, fg, fb]);
    canvas.save();
    canvas.clipRect(this.ck.LTRBRect(0, 0, w, h), this.ck.ClipOp.Intersect, true);
    for (let i = 0; i < count; i++) {
      const radius = w * (0.06 + 0.12 * rand(i, 3));
      const x = rand(i, 1) * w + Math.sin(t * speed * (0.07 + 0.08 * rand(i, 4)) + 6.283 * rand(i, 5)) * w * 0.08;
      const y = rand(i, 2) * h + Math.cos(t * speed * (0.06 + 0.07 * rand(i, 6)) + 6.283 * rand(i, 7)) * h * 0.1;
      // Every third shape is a fainter one in the text colour, for depth.
      const accent = i % 3 !== 2;
      this.paint.setShader(accent ? main : soft);
      this.paint.setAlphaf(accent ? 0.1 + 0.12 * rand(i, 8) : 0.04 + 0.04 * rand(i, 8));
      canvas.save();
      canvas.translate(x, y);
      canvas.scale(radius, radius);
      canvas.drawCircle(0, 0, 1, this.paint);
      canvas.restore();
    }
    canvas.restore();
    this.paint.setShader(null);
  }

  dispose(all = true): void {
    this.shaders.forEach((s) => s.delete());
    this.shaders.clear();
    if (all) this.paint.delete();
  }
}
