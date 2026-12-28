// What is lit, as shapes for the layer that markLayer.ts draws in one go: the colour of each block
// (a solid one: the block's own with the cover on it), the light marks' bands in it, one line around
// each piece, a glow around that. All the pieces of a highlight have the same line: a broad one with
// a glow when they are few, a narrow one, or a single bright pixel when they are hundreds; a block no
// wider than its line is all line. Everything lies on the lit blocks and in the gaps around them,
// only the glow of a few reaches farther. Pure; the shapes are in the picture's pixels, or in turns
// and radii (cells.ts).

import type { RGBA } from "@/treemap/paint";

import { type Cell, End, type Pieces, type Side, type Space, type Stretch } from "./cells";
import type { Box } from "./types";

const TURN = 2 * Math.PI;

// ------------------------------------------------------------------ how strong

/** 0: a broad line, a thin one of the opposite shade in it, a glow; 1: a narrow line; 2: a pixel. */
export type Tier = 0 | 1 | 2;
export interface Weight {
  tier: Tier;
  /** px */
  line: number;
  hair: number;
  glow: number;
}

/** By how many pieces there are and how small most of them are (the short side, CSS px). `was`: the
 *  tier of what was lit just before: not another one for a few pieces more or less. */
export function tierOf(count: number, small: number, was: Tier | null): Tier {
  const over = (n: number, now: boolean) => count > n * (was === null ? 1 : now ? 0.75 : 1.25);
  const many: Tier = over(200, was === 2) ? 2 : over(24, was !== null && was > 0) ? 1 : 0;
  if (count <= 8) return 0; // however small: they have to be found
  return Math.max(many, small < 6 ? 2 : small < 12 ? 1 : 0) as Tier;
}

export function weightOf(tier: Tier, light: boolean, dpr: number): Weight {
  if (tier === 2) return { tier, line: Math.max(1, Math.floor(dpr)), hair: 0, glow: 0 };
  if (tier === 1) return { tier, line: Math.round(1.5 * dpr), hair: 0, glow: 0 };
  return { tier, line: Math.round((light ? 2 : 2.5) * dpr), hair: Math.max(1, Math.round(0.75 * dpr)), glow: Math.round((light ? 13 : 18) * dpr) };
}

// ------------------------------------------------------------------ the shapes

/** What the shader makes of a shape (markLayer.ts). */
export const Shape = {
  /** all of a cell; one corner radius for the corners in a mask; bands or dashes */
  FILL: 0,
  /** a quarter of a ring: the line around a rounded corner */
  RING: 1,
  /** fading away from one side of a stretch */
  GLOW: 2,
  /** the same around a corner */
  GLOW_CORNER: 3,
  /** polar: a line along one of a sector's two radial sides */
  RADIAL: 4,
  /** polar: a glow along it, round its ends */
  GLOW_RADIAL: 5,
} as const;

/** Floats of a shape: the cell, its colour, the bands' colour and whether it has any (or a dash:
 *  period, length, axis, 2), the shape and three numbers for it. */
export const STRIDE = 16;

const CLEAR: RGBA = [0, 0, 0, 0];

/** Shapes in drawing order; the array only grows. */
export class Shapes {
  data = new Float32Array(64 * STRIDE);
  count = 0;

  reset(): this {
    this.count = 0;
    return this;
  }
  put(c: Cell, color: RGBA, alpha: number, extra: readonly number[] = CLEAR, shape: number = Shape.FILL, a = 0, b = 0, d = 0): void {
    if (this.data.length < (this.count + 1) * STRIDE) {
      const more = new Float32Array(2 * this.data.length);
      more.set(this.data);
      this.data = more;
    }
    const o = this.count++ * STRIDE;
    const v = this.data;
    v[o] = c[0];
    v[o + 1] = c[1];
    v[o + 2] = c[2];
    v[o + 3] = c[3];
    v[o + 4] = color[0];
    v[o + 5] = color[1];
    v[o + 6] = color[2];
    v[o + 7] = alpha;
    v[o + 8] = extra[0]!;
    v[o + 9] = extra[1]!;
    v[o + 10] = extra[2]!;
    v[o + 11] = extra[3]!;
    v[o + 12] = shape;
    v[o + 13] = a;
    v[o + 14] = b;
    v[o + 15] = d;
  }
}

/** The colours on a row (markPaint.ts `tintsOf`): lit; only near what is lit; the bands on it. */
export interface Tint {
  both: RGBA;
  rest: RGBA;
  band: RGBA | null;
}
const bandsOf = (t: Tint): readonly number[] => (t.band ? [t.band[0], t.band[1], t.band[2], 1] : CLEAR);

const meet = (a: Cell, b: Cell): Cell | null => {
  const c: Cell = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  return c[0] < c[2] && c[1] < c[3] ? c : null;
};

// ------------------------------------------------------------------ outlines

/** A part of an outline: a cell, or along a sector's side (`radial`: 1 its start, -1 its end). */
export interface Strip {
  cell: Cell;
  side: Side;
  of: number;
  radial: 0 | 1 | -1;
}

/** An outline `w` px wide along the inside of the pieces' edges. `cut`: how much shorter it is at
 *  the corners that are rounded, by cell and corner (top left, top right, bottom right, bottom left). */
export function strips(space: Space, p: Pieces, w: number, cut?: Float32Array): Strip[] {
  const { polar } = space;
  const out: Strip[] = [];
  for (const e of p.edges) {
    const c = p.wide[e.cell]!;
    const flat = e.side % 2 === 0;
    // round a bend the line needs its own width more
    const step = polar && flat ? (w / Math.max(1, e.side === 0 ? c[1] : c[3])) * (polar.unit / TURN) : w;
    const [from, to] = [e.from + cornerCut(cut, e, 0), e.to - cornerCut(cut, e, 1)];
    const deep = Math.min(w, flat ? c[3] - c[1] : polar ? w : c[2] - c[0]);
    const put = (cell: Cell | null) => cell && cell[0] < cell[2] && cell[1] < cell[3] && out.push({ cell, side: e.side, of: e.cell, radial: polar && !flat ? (e.side === 3 ? 1 : -1) : 0 });
    const at = (a: number, b: number, d: number): Cell => (flat ? (e.side === 0 ? [a, c[1], b, c[1] + d] : [a, c[3] - d, b, c[3]]) : polar ? [c[0], a, c[2], b] : e.side === 3 ? [c[0], a, c[0] + d, b] : [c[2] - d, a, c[2], b]);
    put(at(from, to, deep));
    // round a bend, on whatever of the piece is there
    // (along a sector's side the line keeps to that side: the rest is cut to what lies there)
    const edge = e.side === 3 ? c[0] : c[2];
    const on = (cell: Cell, o: Cell): Cell | null => {
      if (!polar || flat) return meet(cell, o);
      if (o[0] > edge || edge > o[2]) return null;
      const [x0, x1] = e.side === 3 ? [edge, Math.min(cell[2], o[2])] : [Math.max(cell[0], o[0]), edge];
      return [x0, Math.max(cell[1], o[1]), x1, Math.min(cell[3], o[3])];
    };
    if (e.lo === End.BEND) for (const o of e.around) put(on(at(e.from - step, e.from, w), o));
    if (e.hi === End.BEND) for (const o of e.around) put(on(at(e.to, e.to + step, w), o));
  }
  return out;
}

/** The corner at an end of a stretch: 0 top left, 1 top right, 2 bottom right, 3 bottom left. */
const cornerAt = (side: Side, end: 0 | 1): number => [[0, 1], [1, 2], [3, 2], [0, 3]][side]![end]!;
const cornerCut = (cut: Float32Array | undefined, e: Stretch, end: 0 | 1): number => (cut && (end ? e.hi : e.lo) === End.CORNER ? cut[4 * e.cell + cornerAt(e.side, end)]! : 0);

/** The radius of each corner of each cell: `radius` where the outline turns there and has the room. */
function cornersOf(space: Space, p: Pieces, radius: (cell: number) => number): Float32Array {
  const out = new Float32Array(4 * p.wide.length);
  if (space.polar) return out;
  const seen = new Uint8Array(out.length);
  const least = new Float32Array(out.length).fill(Infinity);
  for (const e of p.edges)
    for (const end of [0, 1] as const) {
      if ((end ? e.hi : e.lo) !== End.CORNER) continue;
      const at = 4 * e.cell + cornerAt(e.side, end);
      seen[at]!++;
      least[at] = Math.min(least[at]!, (e.to - e.from) / 2);
    }
  for (let i = 0; i < out.length; i++) if (seen[i] === 2) out[i] = Math.floor(Math.min(radius(i >> 2), least[i]!));
  return out;
}

const square = (c: Cell, corner: number, r: number): Cell => {
  const [left, top] = [corner === 0 || corner === 3, corner < 2];
  return [left ? c[0] : c[2] - r, top ? c[1] : c[3] - r, left ? c[0] + r : c[2], top ? c[1] + r : c[3]];
};

export interface Pen {
  accent: RGBA;
  /** the opposite shade */
  ink: RGBA;
  weight: Weight;
}

/** Lines of one width and colour around pieces, round corners included. */
function line(out: Shapes, space: Space, p: Pieces, cut: Float32Array, w: number, color: RGBA, alpha: number, dash?: readonly [number, number], only?: (cell: number) => boolean): void {
  for (const s of strips(space, p, w, cut)) {
    if (only && !only(s.of)) continue;
    const extra = dash ? [dash[0], dash[1], s.side % 2, 2] : CLEAR;
    if (s.radial) out.put(s.cell, color, alpha, extra, Shape.RADIAL, w, s.radial);
    else out.put(s.cell, color, alpha, extra);
  }
  for (let i = 0; i < cut.length; i++) if (cut[i]! > 0 && (!only || only(i >> 2))) out.put(square(p.wide[i >> 2]!, i & 3, cut[i]!), color, alpha, CLEAR, Shape.RING, cut[i]!, i & 3, w);
}

/** The glow around pieces: first of all, so that nothing lit lies under it. */
function glow(out: Shapes, space: Space, p: Pieces, cut: Float32Array, color: RGBA, reach: number): void {
  for (const e of p.edges) {
    const c = p.wide[e.cell]!;
    if (e.side % 2 && space.polar) {
      out.put([c[0], e.from, c[2], e.to], color, 1, CLEAR, Shape.GLOW_RADIAL, reach, e.side === 3 ? 1 : -1);
      continue;
    }
    // half of what two neighbours have in common each: twice as bright there it would show
    const [from, to] = [e.from + cornerCut(cut, e, 0) + e.overLo / 2, e.to - cornerCut(cut, e, 1) - e.overHi / 2];
    const cell: Cell = e.side === 0 ? [from, c[1] - reach, to, c[1]] : e.side === 1 ? [c[2], from, c[2] + reach, to] : e.side === 2 ? [from, c[3], to, c[3] + reach] : [c[0] - reach, from, c[0], to];
    if (to > from) out.put(cell, color, 1, CLEAR, Shape.GLOW, reach, e.side);
    if (space.polar || e.side % 2) continue;
    // the corners, once each
    for (const end of [0, 1] as const) {
      if ((end ? e.hi : e.lo) !== End.CORNER) continue;
      const at = cornerAt(e.side, end);
      const r = cut[4 * e.cell + at]!;
      const [x, y] = [at === 0 || at === 3 ? c[0] + r : c[2] - r, at < 2 ? c[1] + r : c[3] - r];
      const all = r + reach;
      out.put([at === 0 || at === 3 ? x - all : x, at < 2 ? y - all : y, at === 0 || at === 3 ? x : x + all, at < 2 ? y : y + all], color, 1, CLEAR, Shape.GLOW_CORNER, reach, at, r);
    }
  }
}

// ------------------------------------------------------------------ all of it

export interface LitBlocks {
  pieces: Pieces;
  /** corner radius of a cell's own block, px */
  radius: (cell: number) => number;
  tint: (cell: number) => Tint;
  /** what lies in a cell (the treemap's nested blocks), in drawing order */
  nested: { cell: Cell; radius: number; tint: Tint }[];
}

/** Only a part of each of these is meant: `part` of it, in the picture's own direction. */
export interface PartBlocks extends LitBlocks {
  /** the cell's own block, before it was widened */
  own: Cell[];
  /** what of it is meant; null: not known */
  part: (Cell | null)[];
  /** the cell a nested block lies in */
  within: number[];
}

const maskOf = (cut: Float32Array, i: number): [number, number] => {
  let [r, mask] = [0, 0];
  for (let k = 0; k < 4; k++) if (cut[4 * i + k]! > 0) [r, mask] = [cut[4 * i + k]!, mask | (1 << k)];
  return [r, mask];
};

const OFF = 2;

export function putLit(out: Shapes, space: Space, b: LitBlocks, pen: Pen, bands: (piece: number) => boolean): void {
  const { pieces: p } = b;
  const { weight: w, accent, ink } = pen;
  const cut = cornersOf(space, p, (i) => (Math.min(p.wide[i]![2] - p.wide[i]![0], p.wide[i]![3] - p.wide[i]![1]) >= 6 ? b.radius(i) + OFF : 0));
  if (w.glow) glow(out, space, p, cut, accent, w.glow);
  p.wide.forEach((c, i) => {
    const t = b.tint(i);
    const [r, mask] = maskOf(cut, i);
    out.put(c, t.both, 1, bands(p.of[i]!) ? bandsOf(t) : CLEAR, Shape.FILL, r, mask);
  });
  for (const n of b.nested) out.put(n.cell, n.tint.both, 1, bandsOf(n.tint), Shape.FILL, n.radius, 15);
  // the thin line only where there is room for it on both sides
  if (w.hair) line(out, space, p, cut, w.line + w.hair, ink, 1, undefined, (i) => thick(space, p.wide[i]!) >= 2 * (w.line + w.hair) + 4);
  line(out, space, p, cut, w.line, accent, 1);
}

/** Dashes on a dim line. Of many they are fainter: how much of each it is has to be seen first. */
export function putDashes(out: Shapes, space: Space, p: Pieces, pen: Pen, dpr: number, cut: Float32Array = new Float32Array(4 * p.wide.length)): void {
  const { weight: w, accent, ink } = pen;
  const [on, off] = ([[7, 5], [5, 4], [3, 3]] as const)[w.tier].map((x) => Math.max(1, Math.round(x * dpr))) as [number, number];
  if (w.hair) line(out, space, p, cut, w.line + 1, ink, 0.6);
  const n = w.tier ? Math.max(1, Math.floor(dpr)) : w.line;
  line(out, space, p, cut, n, accent, w.tier ? 0.25 : 0.4);
  line(out, space, p, cut, n, accent, w.tier ? 0.7 : 1, [on + off, on]);
}

/** Only the line around cells that lie in something lit. */
export function putOutline(out: Shapes, space: Space, p: Pieces, pen: Pen): void {
  const { weight: w, accent, ink } = pen;
  const cut = new Float32Array(4 * p.wide.length);
  if (w.hair) line(out, space, p, cut, w.line + w.hair, ink, 1, undefined, (i) => thick(space, p.wide[i]!) >= 2 * (w.line + w.hair) + 4);
  line(out, space, p, cut, w.line, accent, 1);
}

/** The short side of a cell, px. */
export const thick = (space: Space, c: Cell): number => Math.min(space.polar ? ((c[2] - c[0]) / space.polar.unit) * TURN * ((c[1] + c[3]) / 2) : c[2] - c[0], c[3] - c[1]);

export function putParts(out: Shapes, space: Space, b: PartBlocks, pen: Pen, bands: (cell: number) => boolean, dpr: number): void {
  const { pieces: p } = b;
  const { weight: w, accent } = pen;
  const cut = cornersOf(space, p, (i) => (Math.min(p.wide[i]![2] - p.wide[i]![0], p.wide[i]![3] - p.wide[i]![1]) >= 6 ? b.radius(i) + OFF : 0));
  if (w.glow) glow(out, space, p, cut, accent, w.glow);
  // up to the rim where it goes up to the block's own
  const parts = b.part.map((s, i): Cell | null => {
    if (!s) return null;
    const [o, c] = [b.own[i]!, p.wide[i]!];
    return [s[0] <= o[0] ? c[0] : s[0], s[1] <= o[1] ? c[1] : s[1], s[2] >= o[2] ? c[2] : s[2], s[3] >= o[3] ? c[3] : s[3]];
  });
  const put = (c: Cell, i: number, t: Tint, r: number, mask: number) => {
    out.put(c, t.rest, 1, CLEAR, Shape.FILL, r, mask);
    const s = parts[i] && meet(c, parts[i]!);
    if (!s) return;
    // of the corners those that are in it
    const [l, u, x, d] = [s[0] === c[0], s[1] === c[1], s[2] === c[2], s[3] === c[3]];
    out.put(s, t.both, 1, bands(i) ? bandsOf(t) : CLEAR, Shape.FILL, r, mask & ((l && u ? 1 : 0) | (x && u ? 2 : 0) | (x && d ? 4 : 0) | (l && d ? 8 : 0)));
  };
  p.wide.forEach((c, i) => put(c, i, b.tint(i), ...maskOf(cut, i)));
  b.nested.forEach((n, k) => put(n.cell, b.within[k]!, n.tint, n.radius, 15));

  // all around it dashes, for the block isn't it; a whole line on the part
  putDashes(out, space, p, pen, dpr, cut);
  const edge = w.tier === 0 ? Math.max(1, Math.round(1.5 * dpr)) : 1;
  for (const s of strips(space, p, w.line, cut)) {
    const c = parts[s.of] && meet(s.cell, parts[s.of]!);
    if (!c) continue;
    if (!s.radial) out.put(c, accent, 1);
    else if (c[s.radial > 0 ? 0 : 2] === s.cell[s.radial > 0 ? 0 : 2]) out.put([s.cell[0], c[1], s.cell[2], c[3]], accent, 1, CLEAR, Shape.RADIAL, w.line, s.radial);
  }
  parts.forEach((s, i) => {
    if (!s) return;
    const c = p.wide[i]!;
    if (space.polar) {
      if (s[2] < c[2]) out.put([s[0], s[1], s[2], s[3]], accent, 1, CLEAR, Shape.RADIAL, edge, -1);
      return;
    }
    if (s[1] > c[1]) out.put([s[0], s[1], s[2], Math.min(s[3], s[1] + edge)], accent, 1);
    if (s[0] > c[0]) out.put([s[0], s[1], Math.min(s[2], s[0] + edge), s[3]], accent, 1);
    if (s[2] < c[2]) out.put([Math.max(s[0], s[2] - edge), s[1], s[2], s[3]], accent, 1);
    if (s[3] < c[3]) out.put([s[0], Math.max(s[1], s[3] - edge), s[2], s[3]], accent, 1);
  });
}

// ------------------------------------------------------------------ how far they reach

/** The part of the picture that cells and `more` px around them take, whole pixels. */
export function reachOf(space: Space, cells: readonly Cell[], more: number): Box | null {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (a: number, b: number, c: number, d: number) => {
    x0 = Math.min(x0, a);
    y0 = Math.min(y0, b);
    x1 = Math.max(x1, c);
    y1 = Math.max(y1, d);
  };
  const { polar } = space;
  for (const c of cells) {
    if (!polar) {
      add(c[0], c[1], c[2], c[3]);
      continue;
    }
    const at = (u: number, r: number) => {
      const th = (u / polar.unit) * TURN;
      const [x, y] = [polar.cx + r * Math.sin(th), polar.cy - r * Math.cos(th)];
      add(x, y, x, y);
    };
    for (const u of [c[0], c[2]]) for (const r of [c[1], c[3]]) at(u, r);
    for (let q = Math.ceil((4 * c[0]) / polar.unit); q <= (4 * c[2]) / polar.unit; q++) at((q * polar.unit) / 4, c[3]);
  }
  const [l, t] = [Math.max(0, Math.floor(x0 - more)), Math.max(0, Math.floor(y0 - more))];
  const [r, b] = [Math.min(space.w, Math.ceil(x1 + more)), Math.min(space.h, Math.ceil(y1 + more))];
  return r > l && b > t ? { x: l, y: t, w: r - l, h: b - t } : null;
}
