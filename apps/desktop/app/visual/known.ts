// The light on the folders the program knows (UI-VZ-36): a Steam library, a Docker disk, a Git
// repository. It says what a place is, never whether it may be deleted.
//
// It is light and nothing else: the selection is a white frame, a plugin's marks have a solid line, a
// synced folder a thin one of a single colour. The light lies where a folder meets what is in it (the
// lower edge of its header, the side of a bar its children are on, the outer arc of a sector), comes
// from where the name is and fades away from there, from cyan to pink; nothing else has a gradient.
// The rectangle and the sector shader draw it (Pattern.GLOW): no image, no layer of its own.
//
// Or it is marked flat (appearance.known_mark, UI-VZ-40): a short bar in front of the folder's name and
// what it is in the same colour after it, or the words alone. Then there is no light: a row says which
// (`KnownRow.mark`), the painters ask it, and the label layer draws the bar with the label.

import { palette, themeName } from "@/lib/theme";
import { type RGBA, rgba } from "@/treemap/paint";

import { isPolarFrame, Kind } from "./frame";
import type { PolarFrame, VisualFrame } from "./types";

/** The values of appearance.known_mark. */
export const KNOWN_MARKS = ["light", "bar", "name"] as const;
export type KnownMark = (typeof KNOWN_MARKS)[number];

export interface KnownRow {
  /** what it is, in the interface language */
  name: string;
  /** `link`: a folder further in that belongs to the same thing (steamapps, common): the line goes on */
  part: "whole" | "link";
  /** how bright, 0–1 */
  power: number;
  /** it was not in the picture before: it lights up for a moment */
  fresh?: boolean;
  /** marked flat, not with the light */
  mark?: Exclude<KnownMark, "light">;
}
/** The known folders of a frame, by row. */
export type KnownRows = ReadonlyMap<number, KnownRow>;

// ------------------------------------------------------------------ which of them are lit
//
// A drive has more than a hundred of them: a developer's folder dozens of projects, a user's a cache
// next to the other. Light on all of them says nothing. So: only where its name can be written, or on
// so large a part of the picture that one asks what it is; several of a kind side by side as one on
// the folder they are in; what is in a lit one of its own kind not at all; and no more than MOST. The
// others are named where one looks at them (the hover card, the details).

/** A known folder of the picture, before it is decided whether it is lit. */
export interface KnownSpot {
  /** which place: the further folders of it (`link`) have the same */
  place: string;
  /** its rule, and what kind of thing that is (KnownPlace.id, .kind) */
  id: string;
  kind: string;
  name: string;
  part: KnownRow["part"];
  /** one of the user's own projects: he knows; only a folder full of them is worth a word */
  project: boolean;
}
export interface PickOptions {
  fontScale: number;
  mark?: KnownMark;
  /** what was lit in the picture before this one (as `lit`), to stay while it is nearly as large */
  was: ReadonlySet<string>;
  /** several of a kind in one folder: what is written on that */
  several(name: string, projects: boolean): string;
  /** the size as it is written, and how wide a text is, in its font size (state/known.ts measures) */
  size?(bytes: number): string;
  ems?(text: string, mono: boolean): number;
}

/** So many at once, the largest; the first FULL of them at full light. */
export const MOST = 8;
const FULL = 4;
/** From so many side by side they are one, where they are most of the folder they are in: three small
 * ones say nothing about a home. */
const SEVERAL = 3;
const MAINLY = 0.5;
/** So much of what is drawn is lit without its name too, where it is wide enough to be seen (CSS px;
 * a sector: along its outer arc): pointing at it tells. */
const LARGE = { share: 0.025, block: [110, 60], bar: [60, 0], sector: 45 } as const;

/** About how wide a text is, where nothing can measure it. */
const about = (s: string): number => [...s].reduce((a, c) => a + (c > "\u2e7f" ? 1 : 0.58), 0);

/** How long a sector's outer arc is, px. */
const arcOf = (f: PolarFrame, row: number): number => (((f.a1[row]! - f.a0[row]!) * 2 * Math.PI) / ((f.info.geometry as { unit?: number } | null)?.unit ?? 1)) * f.r1[row]!;

/** Whether what a folder is can be written on it: the places treemap/paint.ts and flame/paint.ts have
 * for it. A sector never has any (hovering it writes it in the middle): it has to be a wide one. */
export function hasRoom(f: VisualFrame, row: number, name: string, o: Pick<PickOptions, "fontScale" | "size" | "ems" | "mark">): boolean {
  const px = f.info.dpr * o.fontScale;
  const ems = o.ems ?? about;
  if (isPolarFrame(f)) return arcOf(f, row) >= 90 * px;
  const { w, h } = f as unknown as { w: Int32Array; h: Int32Array };
  const bar = o.mark === "bar" ? BAR.room : 0;
  const [own, title, size] = [10.5 * ems(name, false), 11 * ems(f.names[row] ?? "", false), 10.5 * ems(o.size?.(Number(f.size[row])) ?? "100.0 GB", true)];
  if (f.kind[row] === Kind.FOLDER && f.layout === "drawlist.v1") return w[row]! >= (6 + bar + title + 6 + size + 8 + own + (f.tag[row] ? 22 : 5)) * px;
  return w[row]! >= (11 + own + (h[row]! >= 54 * px ? 0 : size + 8)) * px && h[row]! >= 31 * px;
}

/** The known folders of a frame that are lit, by row; `lit`: which places these are. */
export function pickKnown(f: VisualFrame, spots: ReadonlyMap<number, KnownSpot>, o: PickOptions): { rows: KnownRows; lit: Set<string> } {
  interface Light {
    row: number;
    key: string;
    kind: string;
    name: string;
    /** what decides who is first: its size; less for a folder of projects, more for one that was lit */
    weight: number;
    several: boolean;
  }
  const lights: Light[] = [];
  const add = (row: number, key: string, kind: string, name: string, share: number, several: boolean) => {
    if (f.kind[row] === Kind.FOLDER || f.kind[row] === Kind.COLLAPSED) lights.push({ row, key, kind, name, several, weight: Number(f.size[row]) * share * (o.was.has(key) ? 1.25 : 1) });
  };
  const together = new Map<string, [number, KnownSpot][]>();
  for (const [i, k] of spots) {
    if (k.part !== "whole") continue;
    const key = `${f.parent[i]} ${k.project ? "project" : k.id}`;
    together.set(key, [...(together.get(key) ?? []), [i, k]]);
  }
  for (const list of together.values()) {
    const [i, k] = list[0]!;
    const up = f.parent[i]!;
    const mainly = up >= 0 && list.reduce((a, [row]) => a + Number(f.size[row]), 0) >= MAINLY * Number(f.size[up]);
    if (list.length >= SEVERAL && (mainly || k.project)) {
      if (mainly && !spots.has(up)) add(up, `in ${f.key[up]} ${k.project ? "project" : k.id}`, k.kind, o.several(k.name, k.project), k.project ? 0.3 : 1, true);
    } else if (!k.project) for (const [row, one] of list) add(row, one.place, one.kind, one.name, 1, false);
  }
  let all = 0;
  for (let i = 0; i < f.count; i++) if (f.parent[i]! < 0) all += Number(f.size[i]);
  const seen = (row: number): boolean => {
    if (isPolarFrame(f)) return arcOf(f, row) >= LARGE.sector * f.info.dpr;
    const { w, h } = f as unknown as { w: Int32Array; h: Int32Array };
    const [minW, minH] = f.layout === "flame.v1" ? LARGE.bar : LARGE.block;
    return w[row]! >= minW * f.info.dpr && h[row]! >= minH * f.info.dpr;
  };
  // (the words alone: where there is no room for them there is nothing to see)
  const silent = o.mark === "name" && !isPolarFrame(f);
  const large = (l: Light) => !silent && !l.several && Number(f.size[l.row]) >= LARGE.share * all && seen(l.row);
  const flat = o.mark && o.mark !== "light" ? o.mark : undefined;
  const rows = new Map<number, KnownRow>();
  const kinds = new Map<number, Light>();
  const lit = new Set<string>();
  for (const l of lights.sort((a, b) => b.weight - a.weight || a.row - b.row)) {
    if (lit.size >= MOST) break;
    if (rows.has(l.row) || !(hasRoom(f, l.row, l.name, o) || large(l))) continue;
    // inside: of a lit one of its kind it is a part (a launcher's games), in another it is fainter
    let around: Light | undefined;
    for (let p = f.parent[l.row]!; p >= 0 && !around; p = f.parent[p]!) around = kinds.get(p);
    if (around && !around.several && around.kind === l.kind) continue;
    const power = (lit.size < FULL && !l.several ? 1 : 0.75) * (around ? 0.8 : 1);
    lit.add(l.key);
    kinds.set(l.row, l);
    rows.set(l.row, flat ? { name: l.name, part: "whole", power, mark: flat } : { name: l.name, part: "whole", power, fresh: !o.was.has(l.key) });
  }
  // the line goes on through the further folders of a lit place
  if (!flat) for (const [i, k] of spots) if (k.part === "link" && lit.has(k.place) && !rows.has(i)) rows.set(i, { name: k.name, part: "link", power: 0.45, fresh: !o.was.has(k.place) });
  return { rows, lit };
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

/** The short bar in front of the name, CSS px; `room`: with the space after it. */
export const BAR = { w: 3, h: 11, room: 8 } as const;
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
 * ground, else in the block's own ink. Marked flat, in one colour. */
export interface AlsoText {
  text: string;
  font: string;
  color: string;
  inks?: readonly [string, string, string];
}
export function alsoText(name: string, font: string, ground: RGBA, ink: string, mark?: KnownRow["mark"]): AlsoText {
  if (mark) return { text: name, font, color: flatInk(ground, ink) };
  const inks = inkColors();
  return { text: name, font, color: ink, inks: inks.every((c) => onGround(c, ground) >= READABLE) ? inks : undefined };
}
/** The one colour of the words marked flat, the block's own ink where it can't be read. */
export function flatInk(ground: RGBA, ink: string): string {
  const own = inkColors()[0];
  return onGround(own, ground) >= READABLE ? own : ink;
}
/** The colour of the short bar on a known place, undefined where it has none: the light's, on a
 * ground it doesn't stand out from (3:1; so on the light theme's headers) the words', else the
 * block's own ink. */
export function barColor(k: KnownRow | undefined, ground: RGBA, ink: string): string | undefined {
  if (k?.mark !== "bar" || k.part !== "whole") return undefined;
  return [palette().visual.known.light[1], inkColors()[0]].find((c) => onGround(c, ground) >= 3) ?? ink;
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
