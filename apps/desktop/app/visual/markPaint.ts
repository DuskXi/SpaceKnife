// Draws the marks (marks.ts) on the two layers there are over the shapes. Between the blocks and
// their labels what is lit is covered: a block with a colour of its own in that colour, brighter and
// stronger, for what a colour means must still be read; a grey one (a folder) in the accent;
// neighbours run into one piece, seams included. The light marks have bands across all of a piece on
// top of that. Over the labels everything else lies under a veil, one outline goes around each
// piece, and the numbers.
//
// A label stays readable: the cover and the bands are worked out for each fill with its text
// (`coverOf`, `bandOn`), so that no contrast falls below `READABLE` and `ON_BANDS` by them.
//
// Each picture is made once per change on canvases of its own and laid on whole: the fade costs a
// drawImage a frame however many blocks are lit, and what overlaps doesn't add up.

import { tokens } from "@design/tokens";

import { accentHex, onAccentHex, palette, themeName } from "@/lib/theme";
import { fillOf, labelColors, type RGBA, rgba } from "@/treemap/paint";

import { center } from "./colors";
import { fillFor } from "./flame/paint";
import { Kind } from "./frame";
import { type InsideSet, said } from "./inside";
import { eased, Fade, HINT_FADE_MS, HINT_HOLD_MS, MARK_FADE_MS, type MarkSet, type Tint } from "./marks";
import { fromLch, toLch } from "./oklch";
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

/** What a name and a size keep under the cover, unless the block gave them less without it… */
export const READABLE = { ink: 6.5, sub: 5 };
/** …and where a band crosses them. */
export const ON_BANDS = { ink: 5, sub: 4.5 };
const css = (c: RGBA) => `rgb(${c.slice(0, 3).map((x) => Math.round(x * 255)).join(" ")})`;
const apart = (a: RGBA, b: RGBA): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** How much of a block's own paint the cover hides: its texture (the dots of small items, stripes)
 *  still shows. */
export const COVER = 0.75;
/** A fill with less chroma than this has no colour of its own: a folder, 「其他」. */
const GREY = 0.045;
const BLACK: RGBA = [0, 0, 0, 1];
const WHITE: RGBA = [1, 1, 1, 1];

const darkText = (s: Skin): boolean => luminance(rgba(s.ink)) < luminance(s.bg);
const readable = (s: Skin, bg: RGBA, least: { ink: number; sub: number }, before: RGBA): boolean =>
  (["ink", "sub"] as const).every((k) => contrastOn(s[k], bg) >= Math.min(least[k], contrastOn(s[k], before)) - 1e-6);

/** The accent as a soft light: what is grey takes its hue. */
function softLight(bg: RGBA, light: RGBA): RGBA {
  const ch = (b: number, s: number) => {
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (d - b);
  };
  return [ch(bg[0], light[0]), ch(bg[1], light[1]), ch(bg[2], light[2]), 1];
}

/** What a block is to look like when it is lit, `t` of the way (0–1). */
function litOf(s: Skin, accent: RGBA, t: number): RGBA {
  const [L, C, h] = toLch(s.bg);
  if (C < GREY) return blend(softLight(s.bg, accent), t, s.bg);
  // (on the light theme's white a paler colour would stand out less)
  return themeName() === "dark" ? fromLch([L + (darkText(s) ? 0.04 : 0.08) * t, C * (1 + 0.18 * t), h]) : fromLch([L, C * (1 + 0.06 * t), h]);
}

export interface Cover {
  /** laid on at COVER */
  over: RGBA;
  /** what the block comes to with it */
  both: RGBA;
}

const known = new Map<string, unknown>();
function once<T>(key: string, make: () => T): T {
  if (known.size > 2000) known.clear();
  if (!known.has(key)) known.set(key, make());
  return known.get(key) as T;
}
const keyOf = (s: Skin, color: string) => `${themeName()} ${color} ${s.bg} ${s.ink} ${s.sub}`;

/** The cover of a block: as far lit as its label allows. */
export const coverOf = (s: Skin, accent: string): Cover =>
  once(keyOf(s, accent), () => {
    for (let t = 20; ; t--) {
      const to = litOf(s, rgba(accent), t / 20);
      const over = [0, 1, 2].map((i) => Math.max(0, Math.min(1, (to[i]! - (1 - COVER) * s.bg[i]!) / COVER))).concat(1) as unknown as RGBA;
      const both = blend(over, COVER, s.bg);
      if (t === 0 || readable(s, both, READABLE, s.bg)) return { over, both };
    }
  });

/** The bands of the light marks are laid on at this. */
export const BAND = 0.45;
/** They can be seen from this much on (0 … √3). */
const SEEN = 0.09;

/** The bands' colour on a covered block: on a grey one `color` itself; on one with a colour of its
 *  own hardly more than a light of it (a shade, under white text), for two colours mixed are mud. */
export const bandOn = (s: Skin, both: RGBA, color: string): RGBA =>
  once(`band ${keyOf(s, color)} ${both}`, () => {
    const far = darkText(s) ? WHITE : BLACK;
    const from = toLch(s.bg)[1] < GREY ? 0 : 0.6;
    let best = both;
    for (let alpha = BAND; alpha > 0.08; alpha -= 0.05)
      for (let k = from; k <= 1.001; k += 0.1) {
        const c = blend(far, k, rgba(color));
        const on = blend(c, alpha, both);
        if (!readable(s, on, ON_BANDS, both)) continue;
        // laid on at BAND it comes to the same as `c` at `alpha`
        if (apart(on, best) > apart(both, best)) best = blend(c, alpha / BAND, both);
        if (apart(on, both) >= SEEN) return blend(c, alpha / BAND, both);
      }
    return best;
  });

/** The colour of the light marks' bands: the one asked for (`#rrggbb`), else the accent. */
export const bandColor = (asked?: string): string => (/^#[0-9a-f]{6}$/i.test(asked ?? "") ? asked! : accentHex());

/** What lies on a row of this frame; `bands`: the colour of the light marks' bands. */
export const tintsOf = (f: VisualFrame, s: PaintSettings, bands?: string) => {
  const accent = accentHex();
  return (row: Hit): Tint => {
    const skin = skinOf(f, row, s);
    const { over, both } = coverOf(skin, accent);
    return { over: css(over), both: css(both), band: bands && css(bandOn(skin, both, bands)) };
  };
};

// ------------------------------------------------------------------ the two pictures

type Ctx = CanvasRenderingContext2D;

/** A shape widened by `by`. With pointed corners: where four blocks meet, round ones leave a hole
 *  (not so the tips of narrow sectors, which would grow long). */
const spread = (ctx: Ctx, path: Path2D, by: number, join: CanvasLineJoin = "miter"): void => {
  ctx.fill(path);
  if (by <= 0) return;
  ctx.lineJoin = join;
  ctx.miterLimit = 1.5;
  ctx.lineWidth = 2 * by;
  ctx.stroke(path);
};

/** How much of a seam between two lit blocks is closed: they are one piece, and can still be told apart. */
const SEAM = 0.86;

/** The bands: a band with the gap after it, CSS px, and their slope. Wide, soft and nearly level:
 *  free and unknown space, folders waiting for the scan and a plugin's estimates have narrow stripes
 *  at 45°. (Quite level they would run into the seams between small blocks.) */
const BANDS = { period: 24, angle: -0.35 };

/** One period of the bands, soft at both edges. */
export function bandTile(tile: Ctx, dpr: number): HTMLCanvasElement {
  const n = Math.round(BANDS.period * dpr);
  Object.assign(tile.canvas, { width: 8, height: n });
  const edge = 2.5 * dpr;
  for (let y = 0; y < n; y++) {
    // the band is the middle half
    const d = n / 4 - Math.abs(y + 0.5 - n / 2);
    const x = Math.max(0, Math.min(1, d / edge + 0.5));
    tile.fillStyle = `rgb(0 0 0 / ${x * x * (3 - 2 * x)})`;
    tile.fillRect(0, y, 8, 1);
  }
  return tile.canvas;
}

/** Between the blocks and the labels. Each part is made opaque on `sheet` and laid on at once, so
 *  what lies in one another doesn't add up. */
export function paintUnder(ctx: Ctx, sheet: Ctx, tile: Ctx, sets: readonly MarkSet[], W: number, H: number): void {
  const lay = (alpha: number, draw: () => void) => {
    sheet.save();
    sheet.clearRect(0, 0, W, H);
    draw();
    sheet.restore();
    ctx.globalAlpha = alpha;
    ctx.drawImage(sheet.canvas, 0, 0);
  };
  ctx.save();
  lay(COVER, () => {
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
  for (const s of sets) if (s.inside) insideUnder(lay, sheet, s.inside);
  for (const s of sets) {
    const { inside } = s;
    if (!s.bands.length && !inside?.bands.length) continue;
    const pattern = ctx.createPattern(bandTile(tile, s.dpr), "repeat");
    if (!pattern) continue;
    lay(BAND, () => {
      for (const { color, path, unit } of s.bands) {
        sheet.fillStyle = sheet.strokeStyle = color;
        spread(sheet, path, unit ? s.pad : 0);
      }
      // (the blocks of `inside` are none of those above)
      if (inside) {
        sheet.save();
        sheet.clip(inside.strips);
        for (const { color, path } of inside.bands) {
          sheet.fillStyle = color;
          sheet.fill(path);
        }
        sheet.restore();
      }
      // through all of it at once, whatever the blocks
      const [c, i] = [Math.cos(BANDS.angle), Math.sin(BANDS.angle)];
      pattern.setTransform({ a: c, b: i, c: -i, d: c, e: 0, f: 0 });
      sheet.globalCompositeOperation = "destination-in";
      sheet.fillStyle = pattern;
      sheet.fillRect(0, 0, W, H);
    });
  }
  ctx.restore();
}

/** A block that something is in: the cover on the part that is it, a little of it on the rest. */
export const REST = 0.2;
/** How much of the veil is taken off that rest. */
const CLEAR = 0.55;
function insideUnder(lay: (alpha: number, draw: () => void) => void, sheet: Ctx, s: InsideSet): void {
  const fill = (of: InsideSet["tints"]) => {
    for (const { color, path } of of) {
      sheet.fillStyle = color;
      sheet.fill(path);
    }
  };
  lay(REST, () => {
    fill(s.tints);
    sheet.globalCompositeOperation = "destination-out";
    sheet.fill(s.strips);
  });
  lay(COVER, () => {
    fill(s.tints);
    sheet.globalCompositeOperation = "destination-in";
    sheet.fill(s.strips);
  });
}

/** Line widths, CSS px: the accent, the thin line of the opposite shade inside it, the glow. */
const LINES = { full: { line: 2.5, hair: 0.75, glow: 16 }, light: { line: 2, hair: 0.75, glow: 11 } };

/** Over the labels. `sheet` is a canvas of the same size to work on. */
export function paintOver(ctx: Ctx, sheet: Ctx, full: MarkSet | null, light: MarkSet | null, W: number, H: number): void {
  const T = palette().treemap.pointed;
  ctx.save();
  for (const [s, veil] of [[full, T.veil], [light, T.veilLight]] as const) {
    if (!s) continue;
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, W, H);
  }
  // whatever is lit in one of the two is out of both veils
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = ctx.strokeStyle = "#000000";
  for (const s of [full, light]) if (s) spread(ctx, s.area, s.pad);
  if (light?.inside) {
    ctx.globalAlpha = CLEAR; // the block is only where it is
    ctx.fill(light.inside.area);
    ctx.globalAlpha = 1;
    ctx.fill(light.inside.strips);
  }
  ctx.globalCompositeOperation = "source-over";
  if (light?.inside) insideOver(ctx, sheet, light.inside, light.dpr, W, H);
  for (const s of [full, light]) {
    if (!s) continue;
    if (s.edge) outline(ctx, sheet, s.edge, s.pad, s, W, H);
    if (s.inner) outline(ctx, sheet, s.inner, 0, s, W, H);
  }
  if (full) paintNumbers(ctx, full);
  if (light?.inside) paintChips(ctx, light.inside, light.dpr);
  ctx.restore();
}

/** Around a block that something is in: dashes in the accent, for it isn't the block; a whole line
 *  along the part that is it, and one where that ends; a glow outside. */
function insideOver(ctx: Ctx, sheet: Ctx, s: InsideSet, dpr: number, W: number, H: number): void {
  const accent = accentHex();
  const line = (s.many ? 1.25 : 2) * dpr;
  if (!s.many) {
    sheet.save();
    sheet.clearRect(0, 0, W, H);
    sheet.strokeStyle = sheet.shadowColor = accent;
    sheet.shadowBlur = 12 * dpr;
    sheet.lineWidth = 2 * dpr;
    sheet.stroke(s.area);
    sheet.globalCompositeOperation = "destination-out";
    sheet.shadowBlur = 0;
    sheet.shadowColor = "transparent";
    sheet.fillStyle = "#000000";
    sheet.fill(s.area);
    sheet.restore();
    ctx.drawImage(sheet.canvas, 0, 0);
  }
  const stroke = (color: string, width: number, path: Path2D, dash: number[] = []) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.stroke(path);
  };
  ctx.save();
  if (s.many) {
    // faint, or there would be nothing else to see
    ctx.globalAlpha = 0.5;
    stroke(accent, line, s.frame, [3 * dpr, 3 * dpr]);
  } else {
    // on a dim line, and that on the opposite shade: seen on every colour
    ctx.globalAlpha = 0.6;
    stroke(onAccentHex(), line + 1.5 * dpr, s.frame);
    ctx.globalAlpha = 0.35;
    stroke(accent, line, s.frame);
    ctx.globalAlpha = 1;
    stroke(accent, line, s.frame, [7 * dpr, 5 * dpr]);
  }
  ctx.globalAlpha = 1;
  ctx.clip(s.strips);
  stroke(accent, line, s.frame);
  ctx.restore();
  ctx.save();
  ctx.clip(s.area);
  stroke(accent, 1.5 * dpr, s.strips);
  ctx.restore();
}

/** The words in the blocks, on a ground of their own. */
export const CHIP_FONT = (dpr: number): string => `500 ${11 * dpr}px ${tokens.font.family.ui}`;
function paintChips(ctx: Ctx, s: InsideSet, dpr: number): void {
  const C = palette().color;
  ctx.save();
  ctx.font = CHIP_FONT(dpr);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const c of s.chips) {
    ctx.beginPath();
    ctx.roundRect(c.x, c.y, c.w, c.h, 5 * dpr);
    ctx.fillStyle = C.bg.raised;
    ctx.fill();
    ctx.strokeStyle = accentHex();
    ctx.lineWidth = dpr;
    ctx.stroke();
    ctx.fillStyle = C.text.primary;
    ctx.fillText(said(c.text), c.x + 7 * dpr, c.y + c.h / 2 + 0.5 * dpr);
  }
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
  sheet.fillStyle = sheet.strokeStyle = accentHex();
  if (glow) {
    sheet.shadowColor = accentHex();
    sheet.shadowBlur = glow * s.dpr;
  }
  spread(sheet, path, pad + a + b, "round");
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
  private tile: Ctx | null = null;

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
    paintUnder(m.under, sheet, (this.tile ??= this.canvas().getContext("2d")!), [full, light].filter((s) => !!s), w, h);
    m.of = [full, light];
    return m;
  }

  /** Nothing is to be seen: no canvas is kept, not even until the next collection. */
  rest(): void {
    for (const c of [this.made.alone?.over, this.made.alone?.under, this.made.both?.over, this.made.both?.under, this.sheet, this.tile]) if (c) c.canvas.width = c.canvas.height = 0;
    this.made = { alone: null, both: null };
    this.sheet = this.tile = null;
  }

  drop(): void {
    this.rest();
    this.cut();
    this.full = this.light = null;
  }
}
