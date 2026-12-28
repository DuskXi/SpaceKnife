// The light on the folders the program knows (UI-VZ-36): a Steam library, a Docker disk, a Git
// repository. It says what a place is, never whether it may be deleted.
//
// It is light and nothing else: the selection is a white frame, a plugin's marks have a solid line, a
// synced folder a thin one of a single colour. The light lies where a folder meets what is in it (the
// lower edge of its header, the side of a bar its children are on, the outer arc of a sector), comes
// from where the name is and fades away from there, from cyan to pink; nothing else has a gradient.
// The rectangle and the sector shader draw it (Pattern.GLOW): no image, no layer of its own.

import { palette, themeName } from "@/lib/theme";
import { type RGBA, rgba } from "@/treemap/paint";

import { Kind } from "./frame";
import type { VisualFrame } from "./types";

export interface KnownRow {
  /** what it is, in the interface language */
  name: string;
  /** `link`: a folder further in that belongs to the same thing (steamapps, common): the line goes on */
  part: "whole" | "link";
  /** how bright, 0–1 */
  power: number;
  /** it was not in the picture before: it lights up for a moment */
  fresh?: boolean;
}
/** The known folders of a frame, by row. */
export type KnownRows = ReadonlyMap<number, KnownRow>;

/** The largest ones are always at full light; with more of them than MANY the others get fainter,
 * so that a picture full of known places is no brighter than one with a few. */
const FULL = 4;
const MANY = 5;

/** `names`: the known folders among the rows, and whether they are the first or a further one. */
export function knownRows(f: VisualFrame, names: ReadonlyMap<number, Pick<KnownRow, "name" | "part" | "fresh">>): KnownRows {
  const whole = [...names].filter(([, k]) => k.part === "whole").map(([i]) => i);
  const largest = new Set([...whole].sort((a, b) => Number(f.size[b]! - f.size[a]!)).slice(0, FULL));
  const others = whole.length <= MANY ? 1 : Math.max(0.55, (MANY / whole.length) ** 0.55);
  const out = new Map<number, KnownRow>();
  for (const [i, k] of names) {
    if (f.kind[i] !== Kind.FOLDER && f.kind[i] !== Kind.COLLAPSED) continue;
    let inside = false; // in another known place (node_modules in a repository): fainter
    for (let p = f.parent[i]!; p >= 0 && !inside; p = f.parent[p]!) inside = names.get(p)?.part === "whole";
    out.set(i, { ...k, power: k.part === "link" ? 0.45 : (largest.has(i) ? 1 : others) * (inside ? 0.7 : 1) });
  }
  return out;
}

// ------------------------------------------------------------------ its colours and shape

/** How far along the edge it reaches, CSS px. */
export const REACH = { whole: 320, link: 220 } as const;
/** The line's width, CSS px. */
export const LINE = 1.5;
export const LINE_ALPHA = 0.95;
/** How strong what the line sheds is: up into a header, down onto what is in the folder, into a
 * folded block, into a bar or a sector. The size in a header stays at 4.5:1 or more under it. */
export const SHED = { header: 0.2, below: 0.36, folded: 0.5, bar: 0.5 } as const;
/** How deep it sheds, CSS px; into a bar or a sector: of its depth. */
export const DEPTH = { below: 20, folded: 34, bar: 0.8 } as const;

type Three = [RGBA, RGBA, RGBA];
export function lightColors(): Three {
  const c = palette().visual.known.light;
  return [rgba(c[1]), rgba(c[2]), rgba(c[3])];
}
/** The same gradient for the few words that say what it is. */
export function inkColors(): [string, string, string] {
  const c = palette().visual.known.ink;
  return [c[1], c[2], c[3]];
}
/** How bright a place's light is laid on: on white it shows less. */
export const strength = (k: KnownRow): number => k.power * (themeName() === "dark" ? 1 : 1.15);

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
/** What the shaders work out (GLOW_GLSL), for telling what a text lies on: how much of the light is
 * `x` along the edge (of `reach`) and `away` from the line (of `deep`). */
export const shedAt = (x: number, reach: number, away: number, deep: number, alpha: number): number => smooth(1 - clamp(x / reach)) * smooth(clamp(1 - away / deep)) ** 2 * alpha;
/** The light's colour there. */
export function lightAt([a, b, c]: Three, x: number, reach: number): RGBA {
  const t = clamp(x / reach);
  const [p, q, k] = t < 0.5 ? [a, b, 2 * t] : [b, c, 2 * t - 1];
  return [0, 1, 2, 3].map((i) => p[i]! + (q[i]! - p[i]!) * k) as unknown as RGBA;
}

/** `t`: along the edge, 0–1; `away`: px from the line's middle; `line`: its width; `deep`: how deep it
 * sheds; `lit`: how strong the line and what it sheds are. */
export const GLOW_GLSL = `
vec4 glow(float t, float away, float line, float deep, vec2 lit, vec3 c1, vec3 c2, vec3 c3) {
  t = clamp(t, 0.0, 1.0);
  vec3 c = t < 0.5 ? mix(c1, c2, 2.0 * t) : mix(c2, c3, 2.0 * t - 1.0);
  float u = 1.0 - t;
  float s = clamp(1.0 - away / max(deep, 1.0), 0.0, 1.0);
  s = s * s * (3.0 - 2.0 * s);
  float a = max(lit.x * clamp(0.5 + line * 0.5 - away, 0.0, 1.0), lit.y * s * s);
  a = min(a * u * u * (3.0 - 2.0 * u), 1.0);
  return vec4(c * a, a);
}`;

/** The first time a place is in the picture it lights up a little and settles: quick to come, slow
 * to go. `t`: 0–1 of ENTER_MS. */
export const ENTER_MS = 420;
export function entering(t: number): number {
  if (t >= 1) return 1;
  return t < 0.3 ? 1.5 * (t / 0.3) : 1.5 - 0.5 * ((t - 0.3) / 0.7) ** 0.8;
}

// ------------------------------------------------------------------ what is written there

function luminance([r, g, b]: RGBA): number {
  const f = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
/** `top` over the opaque `under`, at `a` times its own alpha. */
export function layOver(top: RGBA, a: number, under: RGBA): RGBA {
  const k = Math.min(1, top[3] * a);
  return [0, 1, 2].map((i) => top[i]! * k + under[i]! * (1 - k)).concat(1) as unknown as RGBA;
}
/** Contrast of a text (its colour may be translucent) on an opaque ground. */
export function onGround(ink: string, ground: RGBA): number {
  const [a, b] = [luminance(layOver(rgba(ink), 1, ground)), luminance(ground)].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}
const READABLE = 4.5;

/** A text the light falls on: where its middle is, along the edge and away from the line. */
export interface Under {
  ink: string;
  x: number;
  away: number;
}
/** How much of `alpha` the light may shed so that every text keeps 4.5:1 (or what it had without). */
export function shedRoom(ground: RGBA, texts: readonly Under[], reach: number, deep: number, alpha: number): number {
  const c = lightColors();
  for (let k = 1; k > 0.05; k -= 0.1)
    if (texts.every((t) => onGround(t.ink, layOver(lightAt(c, t.x, reach), shedAt(t.x, reach, t.away, deep, alpha * k), ground)) >= Math.min(READABLE, onGround(t.ink, ground)) - 1e-6)) return alpha * k;
  return 0;
}

/** The words that say what a place is: in the light's gradient where that can be read on the
 * ground, else in the block's own ink. */
export interface AlsoText {
  text: string;
  font: string;
  color: string;
  inks?: readonly [string, string, string];
}
export function alsoText(name: string, font: string, ground: RGBA, ink: string): AlsoText {
  const inks = inkColors();
  return { text: name, font, color: ink, inks: inks.every((c) => onGround(c, ground) >= READABLE) ? inks : undefined };
}

// ------------------------------------------------------------------ as an instance of the rectangle shader

/** Where a light goes, physical px: a block or bar, the line's y in it, how strong the line is and
 * what it sheds above and below, and how deep below. */
export interface GlowBox {
  x: number;
  y: number;
  w: number;
  h: number;
  line: number;
  lit: number;
  up: number;
  down: number;
  deep: number;
  radius: number;
}

/** The slots of a light (treemap/gl.ts, pattern 5). A further folder of a place has only the line. */
export function glowOf(b: GlowBox, k: KnownRow, dpr: number): { h: number; fill: RGBA; shape: Record<string, unknown> } {
  const [a, c, d] = lightColors();
  const link = k.part === "link";
  const on = (x: RGBA, alpha: number): RGBA => [x[0], x[1], x[2], alpha];
  return {
    h: Math.min(b.h, link ? b.line + LINE * dpr : b.line + b.deep),
    fill: on(a, b.lit),
    shape: { border: on(c, link ? 0 : b.down), patternColor: on(d, link ? 0 : b.up), borderWidth: (link ? 1 : LINE) * dpr, radius: b.radius, topOnly: true, pattern: 5, patternSize: REACH[k.part] * dpr, line: b.line, fresh: k.fresh },
  };
}

/** The same light on a canvas, for a header that is drawn again over the picture: row by row what
 * the shader works out (GLOW_GLSL). */
export function paintGlow(ctx: CanvasRenderingContext2D, b: GlowBox, k: KnownRow, dpr: number): void {
  const link = k.part === "link";
  const line = (link ? 1 : LINE) * dpr;
  const reach = REACH[k.part] * dpr;
  const colors = lightColors();
  const along = ctx.createLinearGradient(b.x, 0, b.x + reach, 0);
  for (let i = 0; i <= 16; i++) {
    const [r, g, bl] = lightAt(colors, i, 16);
    along.addColorStop(i / 16, `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(bl * 255)} / ${smooth(1 - i / 16).toFixed(4)})`);
  }
  ctx.save();
  ctx.fillStyle = along;
  const bottom = Math.min(b.h, b.line + (link ? line : b.deep));
  for (let y = 0; y < bottom; y++) {
    const away = y + 0.5 - b.line;
    const shed = link ? 0 : away > 0 ? b.down : b.up;
    const a = Math.max(b.lit * clamp(0.5 + line / 2 - Math.abs(away)), shed * smooth(clamp(1 - Math.abs(away) / Math.max(1, away > 0 ? b.deep : b.line))) ** 2);
    if (a <= 0.002) continue;
    ctx.globalAlpha = Math.min(1, a);
    ctx.fillRect(b.x, b.y + y, Math.min(b.w, reach), 1);
  }
  ctx.restore();
}
