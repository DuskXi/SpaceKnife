// Draws the marks (marks.ts) on the two layers there are over the shapes: between the blocks and
// their labels the accent colour over what is lit, neighbours run into one piece, seams included;
// over the labels everything else under a veil, one outline around each piece, and the numbers.
//
// A block keeps its label readable under the colour: it is laid on in a shade worked out from the
// block's fill and its text (`tintOver`), so that no contrast falls below `READABLE` by it.
//
// Each picture is made once per change on canvases of its own and laid on whole: the fade costs a
// drawImage a frame however many blocks are lit, and what overlaps doesn't get darker.

import { tokens } from "@design/tokens";

import { accentHex, onAccentHex, palette } from "@/lib/theme";
import { fillOf, labelColors, type RGBA, rgba } from "@/treemap/paint";

import { center } from "./colors";
import { fillFor } from "./flame/paint";
import { Kind } from "./frame";
import { eased, Fade, HINT_FADE_MS, HINT_HOLD_MS, MARK_FADE_MS, type MarkSet } from "./marks";
import { rowPlace } from "./places";
import type { Hit, PaintSettings, RectFrame, VisualFrame } from "./types";

// ------------------------------------------------------------------ the colour on a block

/** What a row is painted with, and the colours of its label. */
export interface Skin {
  bg: RGBA;
  ink: string;
  sub: string;
}

/** A row's fill and label colours, as its component paints them. */
export function skinOf(f: VisualFrame, row: Hit, s: PaintSettings): Skin {
  const T = palette().treemap;
  if (row < 0) return { bg: center().bg, ink: center().text, sub: center().sub };
  const kind = f.kind[row]!;
  const nested = f.layout === "drawlist.v1";
  if (nested && kind === Kind.FOLDER) {
    const l = (T.level as Record<string, { headerBg: string; headerText: string; headerSub: string }>)[String(Math.min(f.depth[row]!, 4) - 1)]!;
    return { bg: rgba(l.headerBg), ink: l.headerText, sub: l.headerSub };
  }
  const diff = s.diffTiers && f.delta ? s.diffTiers : undefined;
  const S = kind === Kind.FREE ? T.free : kind === Kind.UNKNOWN ? T.unknown : kind === Kind.PENDING || (!diff && rowPlace(kind, f.flags[row]!)?.hollow) ? T.pending : null;
  if (S) return { bg: rgba(S.stripeA), ink: S.text, sub: S.sub };
  const bg = nested ? fillOf(f as RectFrame, row, s.colorMode, s.classIds, diff, s.classColors) : fillFor(f as RectFrame, row, s);
  const [ink, sub] = labelColors(bg);
  return { bg, ink, sub };
}

/** `top` over an opaque `under`. */
export const blend = (top: RGBA, alpha: number, under: RGBA): RGBA => [0, 1, 2].map((i) => top[i]! * alpha + under[i]! * (1 - alpha)).concat(1) as unknown as RGBA;

const luminance = (c: RGBA): number => {
  const ch = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
};
/** Contrast of a text colour (it may be translucent) on an opaque ground. */
export function contrastOn(text: string, bg: RGBA): number {
  const c = rgba(text);
  const [a, b] = [luminance(blend(c, c[3], bg)), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}

/** What a name and a size keep under the colour, unless the block gave them less without it. */
export const READABLE = { ink: 6.5, sub: 5 };
const shades = new Map<string, RGBA>();
const css = (c: RGBA) => `rgb(${c.slice(0, 3).map((x) => Math.round(x * 255)).join(" ")})`;

/** A dark accent (the light theme's) is laid under dark text as light as the dark theme's is, or
 *  yellow and orange turn to mud; as long as the block still changes this much (0 … √3). */
const LIGHT = 0.34;
const SEEN = 0.26;

/** The accent in the shade that leaves the label its contrast when laid on `skin` at `alpha`: as it
 *  is where that will do, else lighter under dark text and darker under light text. */
export function tintOver(skin: Skin, accent: string, alpha: number): RGBA {
  const key = `${accent} ${alpha} ${skin.bg} ${skin.ink} ${skin.sub}`;
  const known = shades.get(key);
  if (known) return known;
  const color = rgba(accent);
  const dark = luminance(rgba(skin.ink)) < luminance(skin.bg); // the text
  const far: RGBA = dark ? [1, 1, 1, 1] : [0, 0, 0, 1];
  const texts = (["ink", "sub"] as const).map((k) => ({ t: skin[k], least: Math.min(READABLE[k], contrastOn(skin[k], skin.bg)) }));
  const at = (k: number) => blend(far, k / 20, color);
  const changed = (k: number) => {
    const c = blend(at(k), alpha, skin.bg);
    return Math.hypot(c[0] - skin.bg[0], c[1] - skin.bg[1], c[2] - skin.bg[2]);
  };
  let k = 0;
  while (k < 20 && !texts.every(({ t, least }) => contrastOn(t, blend(at(k), alpha, skin.bg)) >= least)) k++;
  if (dark) while (k < 20 && luminance(at(k)) < LIGHT && changed(k + 1) >= SEEN) k++;
  const shade = at(k);
  if (shades.size > 2000) shades.clear();
  shades.set(key, shade);
  return shade;
}

/** The colour laid on a row of this frame. */
export const tintsOf = (f: VisualFrame, s: PaintSettings) => {
  const accent = accentHex();
  const alpha = palette().treemap.pointed.tint;
  return (row: Hit): { over: string; both: string } => {
    const skin = skinOf(f, row, s);
    const over = tintOver(skin, accent, alpha);
    return { over: css(over), both: css(blend(over, alpha, skin.bg)) };
  };
};

// ------------------------------------------------------------------ the two pictures

type Ctx = CanvasRenderingContext2D;

const spread = (ctx: Ctx, path: Path2D, by: number): void => {
  ctx.fill(path);
  if (by <= 0) return;
  ctx.lineWidth = 2 * by;
  ctx.stroke(path);
};

/** How much of a seam between two lit blocks is closed: they are one piece, and can still be told apart. */
const SEAM = 0.86;

/** Between the blocks and the labels. Each part is made opaque on `sheet` and laid on at once, so
 *  what lies in one another doesn't add up. */
export function paintUnder(ctx: Ctx, sheet: Ctx, sets: readonly MarkSet[], W: number, H: number): void {
  const lay = (alpha: number, draw: () => void) => {
    sheet.save();
    sheet.clearRect(0, 0, W, H);
    sheet.lineJoin = "round";
    draw();
    sheet.restore();
    ctx.globalAlpha = alpha;
    ctx.drawImage(sheet.canvas, 0, 0);
  };
  ctx.save();
  lay(palette().treemap.pointed.tint, () => {
    for (const s of sets)
      for (const { color, path } of s.tints) {
        sheet.fillStyle = color;
        sheet.fill(path);
      }
  });
  lay(SEAM, () => {
    for (const s of sets)
      for (const { color, path } of s.seams) {
        sheet.fillStyle = sheet.strokeStyle = color;
        spread(sheet, path, s.pad);
      }
    sheet.globalCompositeOperation = "destination-out";
    for (const s of sets) sheet.fill(s.core);
  });
  ctx.restore();
}

/** Line widths, CSS px: the accent, the thin line of the opposite shade inside it, the glow. */
const LINES = { full: { line: 2.5, hair: 0.75, glow: 16 }, light: { line: 2, hair: 0.75, glow: 0 } };

/** Over the labels. `sheet` is a canvas of the same size to work on. */
export function paintOver(ctx: Ctx, sheet: Ctx, full: MarkSet | null, light: MarkSet | null, W: number, H: number): void {
  const T = palette().treemap.pointed;
  ctx.save();
  ctx.lineJoin = "round";
  for (const [s, veil] of [[full, T.veil], [light, T.veilLight]] as const) {
    if (!s) continue;
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, W, H);
  }
  // whatever is lit in one of the two is out of both veils
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = ctx.strokeStyle = "#000000";
  for (const s of [full, light]) if (s) spread(ctx, s.area, s.pad);
  ctx.globalCompositeOperation = "source-over";
  for (const s of [full, light]) {
    if (!s) continue;
    if (s.edge) outline(ctx, sheet, s.edge, s.pad, s, W, H);
    if (s.inner) outline(ctx, sheet, s.inner, 0, s, W, H);
  }
  if (full) paintNumbers(ctx, full);
  ctx.restore();
}

/** One line around a shape widened by `pad`: the shape widened more, less the shape widened less.
 *  At the edge of the picture the line stays inside it. */
function outline(ctx: Ctx, sheet: Ctx, path: Path2D, pad: number, s: MarkSet, W: number, H: number): void {
  const { line, hair, glow } = LINES[s.light ? "light" : "full"];
  const [a, b] = [line * s.dpr, hair * s.dpr];
  const inside = (by: number, draw: () => void) => {
    sheet.save();
    sheet.beginPath();
    sheet.rect(by, by, W - 2 * by, H - 2 * by);
    sheet.clip();
    draw();
    sheet.restore();
  };
  sheet.save();
  sheet.clearRect(0, 0, W, H);
  sheet.lineJoin = "round";
  sheet.fillStyle = sheet.strokeStyle = accentHex();
  if (glow) {
    sheet.shadowColor = accentHex();
    sheet.shadowBlur = glow * s.dpr;
  }
  spread(sheet, path, pad + a + b);
  sheet.shadowBlur = 0;
  sheet.shadowColor = "transparent";
  sheet.fillStyle = sheet.strokeStyle = onAccentHex();
  inside(a, () => spread(sheet, path, pad + b));
  sheet.globalCompositeOperation = "destination-out";
  inside(a + b, () => spread(sheet, path, pad));
  sheet.restore();
  ctx.drawImage(sheet.canvas, 0, 0);
}

/** The rings around small blocks, the numbers and the lines to them. */
function paintNumbers(ctx: Ctx, s: MarkSet): void {
  const px = s.dpr;
  const accent = accentHex();
  const ink = onAccentHex();
  const strokes = (draw: () => void, line: number, hair: number) => {
    for (const [color, width] of [[ink, line + 2 * hair], [accent, line]] as const) {
      ctx.beginPath();
      draw();
      ctx.strokeStyle = color;
      ctx.lineWidth = width * px;
      ctx.stroke();
    }
  };
  ctx.lineCap = "round";
  for (const { ring, badge } of s.marks) {
    if (badge?.stem) {
      const [p, q] = badge.stem;
      strokes(() => (ctx.moveTo(p.x, p.y), ctx.lineTo(q.x, q.y)), 1.5, 1);
    }
    if (!ring) continue;
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 12 * px;
    strokes(() => ctx.arc(ring.x, ring.y, ring.r, 0, 2 * Math.PI), 2, 1);
    ctx.restore();
  }
  ctx.font = `600 ${11 * px}px ${tokens.font.family.ui}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const { badge: b, no } of s.marks) {
    if (!b) continue;
    for (const [color, by] of [[ink, 1.5 * px], [accent, 0]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(b.x - b.w / 2 - by, b.y - b.h / 2 - by, b.w + 2 * by, b.h + 2 * by, b.h / 2 + by);
      ctx.fill();
    }
    ctx.fillStyle = ink;
    ctx.fillText(String(no), b.x, b.y + 0.75 * px);
  }
}

// ------------------------------------------------------------------ kept, and faded

/** The two pictures of a set of marks; `of`: which marks they show (null: to be made again). */
interface Made {
  over: Ctx;
  under: Ctx;
  of: readonly [MarkSet | null, MarkSet | null] | null;
}

/** The marks of one view: the full ones and the light ones over them, each with its fade. Both draw
 *  loops of the host ask it at every frame. */
export class MarkLayers {
  private full: MarkSet | null = null;
  private light: MarkSet | null = null;
  private readonly fades = { full: new Fade(), light: new Fade() };
  private size = { w: 0, h: 0 };
  /** the full marks alone, and with the light ones */
  private made: { alone: Made | null; both: Made | null } = { alone: null, both: null };
  private sheet: Ctx | null = null;

  constructor(private readonly canvas: () => HTMLCanvasElement = () => document.createElement("canvas")) {}

  /** What is marked in the picture of this size; null: nothing any more (it stays until it has faded). */
  put(which: "full" | "light", set: MarkSet | null, w: number, h: number): void {
    if (this.size.w !== w || this.size.h !== h) (this.drop(), (this.size = { w, h }));
    if (set) this[which] = set;
  }

  /** Whether they are to be seen; `still`: 「减少动画」. */
  show(which: "full" | "light", on: boolean, now: number, still: boolean): void {
    const f = this.fades[which];
    if (which === "full") f.go(on ? 1 : 0, now, still ? 0 : MARK_FADE_MS);
    else f.go(on ? 1 : 0, now, still ? 0 : HINT_FADE_MS, on || still ? 0 : HINT_HOLD_MS);
  }

  /** Gone at once: another picture is on its way. */
  cut(): void {
    this.fades.full.cut();
    this.fades.light.cut();
  }

  level = (which: "full" | "light", now: number): number => (this[which] ? eased(this.fades[which].at(now)) : 0);
  moving = (now: number): boolean => (!!this.full && this.fades.full.moving(now)) || (!!this.light && this.fades.light.moving(now));
  /** Whether there is anything to draw, now or in a moment. */
  live = (now: number): boolean => this.moving(now) || this.level("full", now) > 0 || this.level("light", now) > 0;

  over = (ctx: Ctx, now: number): void => this.lay(ctx, now, "over");
  /** Under what is on the canvas already: the labels. */
  under(ctx: Ctx, now: number): void {
    ctx.save();
    ctx.globalCompositeOperation = "destination-over";
    this.lay(ctx, now, "under");
    ctx.restore();
  }

  private lay(ctx: Ctx, now: number, which: "over" | "under"): void {
    const [a, b] = [this.level("full", now), this.level("light", now)];
    ctx.save();
    if (b > 0) {
      ctx.globalAlpha = b;
      ctx.drawImage(this.make("both", this.fades.full.on ? this.full : null, this.light)[which].canvas, 0, 0);
    }
    if (a > 0 && b < 1) {
      ctx.globalAlpha = a * (1 - b);
      ctx.drawImage(this.make("alone", this.full, null)[which].canvas, 0, 0);
    }
    ctx.restore();
  }

  private blank = (): Ctx => Object.assign(this.canvas(), { width: this.size.w, height: this.size.h }).getContext("2d")!;

  private make(which: "alone" | "both", full: MarkSet | null, light: MarkSet | null): Made {
    const m = (this.made[which] ??= { over: this.blank(), under: this.blank(), of: null });
    if (m.of?.[0] === full && m.of[1] === light) return m;
    const { w, h } = this.size;
    for (const c of [m.over, m.under]) c.clearRect(0, 0, w, h);
    const sheet = (this.sheet ??= this.blank());
    paintOver(m.over, sheet, full, light, w, h);
    paintUnder(m.under, sheet, [full, light].filter((s) => !!s), w, h);
    m.of = [full, light];
    return m;
  }

  /** Nothing is to be seen: no canvas is kept, not even until the next collection. */
  rest(): void {
    for (const c of [this.made.alone?.over, this.made.alone?.under, this.made.both?.over, this.made.both?.under, this.sheet]) if (c) c.canvas.width = c.canvas.height = 0;
    this.made = { alone: null, both: null };
    this.sheet = null;
  }

  drop(): void {
    this.rest();
    this.cut();
    this.full = this.light = null;
  }
}
