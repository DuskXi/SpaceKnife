// What a plugin points out in the picture (docs/plugins.md, section 5.2; UI-SPEC UI-VZ-33): which
// blocks are lit, which of them hang together, their numbers, and where the note goes. Two weights:
// the full marks of `show` (numbered, with a note, they stay) and the light ones of a row of a chart
// the pointer is on (`hint`: neither numbers nor a note, there and gone at once). Pure: outlines come
// from the component's geometry, so blocks, bars and sectors are treated alike; markPaint.ts draws.
//
//   const set = markSet(geometry, frame, { rows, light: true }, dpr, tintOf);
//
// `rows` are rows of this frame (HIT_NONE for what isn't drawn: it only takes its number with it).

import { tokens } from "@design/tokens";

import { blockRadius } from "@/treemap/paint";

import { Kind } from "./frame";
import type { InsideSet, Within } from "./inside";
import { type Box, HIT_NONE, HIT_ROOT, type Hit, type PathSink, type Pt, type VisualFrame, type VisualGeometry } from "./types";

export type NewPath = () => Path2D;
const path2d: NewPath = () => new Path2D();

/** The colours that go on a block: laid on it, what it comes to with that, the bands of the light
 *  marks (markPaint.ts). */
export interface Tint {
  over: string;
  both: string;
  band?: string;
}

/** Rows to light, and how: the full marks in the plugin's order, or the light ones. */
export interface MarkPick {
  rows: readonly Hit[];
  light: boolean;
  /** with the light ones: blocks that something is in */
  inside?: readonly Within[];
}

export interface Badge {
  /** its middle */
  x: number;
  y: number;
  w: number;
  h: number;
  /** from the block to it, where it stands beside a small one */
  stem: [Pt, Pt] | null;
}

/** One of the full marks. Device px. */
export interface Mark {
  /** 1… in the plugin's order */
  no: number;
  hit: Hit;
  /** of all of it: with a folder's contents, which the flame graphs draw beyond it */
  box: Box;
  /** the outlines of all of it as points, one list per closed line */
  rim: Pt[][];
  /** around a block too small to be found by its outline */
  ring: { x: number; y: number; r: number } | null;
  /** its number; null when it is the only one */
  badge: Badge | null;
}

export interface MarkSet {
  light: boolean;
  dpr: number;
  /** all that is lit, parents first */
  rows: Hit[];
  /** the same as one shape: neighbours overlap once it is widened by `pad` */
  area: Path2D;
  /** the part of it that gets an outline: scattered crumbs only get the colour */
  edge: Path2D | null;
  /** marks within other marks: a line of their own */
  inner: Path2D | null;
  /** half the seam between two blocks, so that they run into one */
  pad: number;
  /** what lies between the blocks and their labels, by colour: folders first, then the rest */
  tints: { color: string; path: Path2D }[];
  /** the blocks once more by the colour that they come to with it: for the seams between them */
  seams: { color: string; path: Path2D }[];
  /** the light marks' bands, by colour, as the tints; `unit`: with the seams around these. None on
   * crumbs */
  bands: { color: string; path: Path2D; unit: boolean }[];
  /** the blocks less their very edge: what the seams stay out of */
  core: Path2D;
  /** how many pieces the light marks fall into, and how many are outlined (0: not counted) */
  pieces: number;
  outlined: number;
  marks: Mark[];
  /** with the light ones: blocks that something is in (inside.ts) */
  inside: InsideSet | null;
}

/** A piece of the light marks smaller than this (CSS px²) gets no outline; of more than FEW pieces
 *  only those get one that are a good part of all that is lit. */
const EDGE_AREA = 900;
const FEW = 24;
const EDGE_SHARE = 1 / 40;
/** Nor bands on one smaller than this, however many there are: they would only be spots. */
const BAND_AREA = 1600;
const BADGE = 18;
const STEM = 9;

// ------------------------------------------------------------------ outlines

/** Rounds the corners of the rectangles that go through it, as the blocks are drawn. */
export function rounded(out: PathSink, r: number): PathSink {
  const Q = Math.PI / 2;
  return {
    moveTo: (x, y) => out.moveTo(x, y),
    lineTo: (x, y) => out.lineTo(x, y),
    arc: (x, y, radius, a, b, ccw) => out.arc(x, y, radius, a, b, ccw),
    closePath: () => out.closePath(),
    rect(x, y, w, h) {
      const c = Math.min(r, w / 2, h / 2);
      if (!(c > 0)) return out.rect(x, y, w, h);
      out.moveTo(x + c, y);
      out.arc(x + w - c, y + c, c, -Q, 0);
      out.arc(x + w - c, y + h - c, c, 0, Q);
      out.arc(x + c, y + h - c, c, Q, 2 * Q);
      out.arc(x + c, y + c, c, 2 * Q, 3 * Q);
      out.closePath();
    },
  };
}

/** Points along an outline, at most `step` apart (arcs also every 10°). */
export class Rim implements PathSink {
  lines: Pt[][] = [];
  constructor(private readonly step: number) {}

  moveTo(x: number, y: number): void {
    this.lines.push([{ x, y }]);
  }
  lineTo(x: number, y: number): void {
    const line = this.lines.at(-1);
    if (!line) return this.moveTo(x, y);
    const from = line.at(-1)!;
    const n = Math.max(1, Math.ceil(Math.hypot(x - from.x, y - from.y) / this.step));
    for (let i = 1; i <= n; i++) line.push({ x: from.x + ((x - from.x) * i) / n, y: from.y + ((y - from.y) * i) / n });
  }
  arc(x: number, y: number, r: number, a: number, b: number, ccw = false): void {
    const turn = 2 * Math.PI;
    const raw = ccw ? a - b : b - a;
    const sweep = raw >= turn ? turn : ((raw % turn) + turn) % turn;
    const n = Math.max(1, Math.ceil(Math.max(sweep / (Math.PI / 18), (sweep * r) / this.step)));
    const at = (i: number) => a + ((ccw ? -1 : 1) * sweep * i) / n;
    if (this.lines.length) this.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
    else this.moveTo(x + r * Math.cos(a), y + r * Math.sin(a));
    const line = this.lines.at(-1)!;
    for (let i = 1; i <= n; i++) line.push({ x: x + r * Math.cos(at(i)), y: y + r * Math.sin(at(i)) });
  }
  closePath(): void {
    const first = this.lines.at(-1)?.[0];
    if (first) this.lineTo(first.x, first.y);
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }
}

/** Whether a point lies within the outline (its holes don't count). */
export function within(rim: readonly Pt[][], p: Pt): boolean {
  let odd = false;
  for (const line of rim) {
    for (let i = 0, j = line.length - 1; i < line.length; j = i++) {
      const [a, b] = [line[i]!, line[j]!];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
    }
  }
  return odd;
}

/** The point of the outline that is farthest in a direction. */
function farthest(rim: readonly Pt[][], dx: number, dy: number): Pt {
  let best: Pt = { x: 0, y: 0 };
  let top = -Infinity;
  for (const line of rim)
    for (const p of line) {
      const d = p.x * dx + p.y * dy;
      if (d > top) [best, top] = [p, d];
    }
  return best;
}

const union = (a: Box | null, b: Box | null): Box | null => {
  if (!a || !b) return a ?? b;
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
export const overlap = (a: Box, b: Box, room = 0): boolean => a.x < b.x + b.w + room && b.x < a.x + a.w + room && a.y < b.y + b.h + room && b.y < a.y + a.h + room;

// ------------------------------------------------------------------ what hangs together

/** Groups of outlines that come within `reach` of each other: the number of each one's group. */
export function groups(rims: readonly (readonly Pt[][])[], reach: number): number[] {
  const up = rims.map((_, i) => i);
  const top = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]!]!;
    return i;
  };
  // points by cell of `reach`: what is that near lies in the same cell or one beside it
  const cells = new Map<number, { p: Pt; of: number }[]>();
  const key = (x: number, y: number) => (Math.floor(x / reach) + 4) * 65536 + Math.floor(y / reach) + 4;
  rims.forEach((rim, of) => {
    for (const line of rim)
      for (const p of line) {
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (const q of cells.get(key(p.x + dx * reach, p.y + dy * reach)) ?? []) if (q.of !== of && top(q.of) !== top(of) && Math.hypot(q.p.x - p.x, q.p.y - p.y) <= reach) up[top(of)] = top(q.of);
        const at = key(p.x, p.y);
        const there = cells.get(at);
        if (!there) cells.set(at, [{ p, of }]);
        else if (!there.some((q) => q.of === of && q.p.x === p.x && q.p.y === p.y)) there.push({ p, of });
      }
  });
  return up.map((_, i) => top(i));
}

// ------------------------------------------------------------------ the marks

/** Everything there is to draw of a pick; `tintOf`: the colours on a row. */
export function markSet<F extends VisualFrame>(g: VisualGeometry<F>, f: F, pick: MarkPick, dpr: number, tintOf: (hit: Hit) => Tint, newPath: NewPath = path2d): MarkSet {
  const nested = f.layout === "drawlist.v1"; // the treemap draws a folder's blocks inside it
  const T = tokens.treemap.geometry;
  const gap = (f.info.geometry as { gap?: number } | null)?.gap ?? T.gap * dpr;
  const radius = (r: Hit) => (nested && r >= 0 ? blockRadius(f.kind[r]!, T) : T.fileRadius) * dpr;
  const add = (r: Hit, out: Path2D, inset = 0) => g.path(f, r, inset, rounded(out, radius(r) - inset));
  // a block with a lit neighbour has square corners towards it, or the four round ones leave a hole
  const lay = (r: Hit, out: Path2D) => (alone(r) ? add(r, out) : g.path(f, r, 0, out));

  // rows come before their children: one pass takes what lies in the picked ones along
  const how = new Uint8Array(f.count); // 1: picked, 2: within one
  for (const r of pick.rows) if (r >= 0 && r < f.count) how[r] = 1;
  const rows: Hit[] = [];
  const units: Hit[] = [];
  const inner: Hit[] = [];
  const unitOf = new Int32Array(f.count); // the unit a lit row belongs to
  if (pick.rows.includes(HIT_ROOT) && g.bounds(f, HIT_ROOT)) (rows.push(HIT_ROOT), units.push(HIT_ROOT));
  for (let i = 0; i < f.count; i++) {
    const p = f.parent[i]!;
    const held = p >= 0 && how[p]! > 0;
    if (how[i] === 1 && held) inner.push(i);
    if (!how[i] && held) how[i] = 2;
    if (!how[i]) continue;
    rows.push(i);
    if (!nested || !held) unitOf[i] = units.push(i) - 1;
    else unitOf[i] = unitOf[p]!;
  }

  const rims = units.map((r) => {
    const rim = new Rim(4 * dpr);
    g.path(f, r, 0, rim);
    return rim.lines;
  });
  const piece = units.length > 1 ? groups(rims, gap + 2 * dpr) : [0];
  const inPiece = new Map<number, number>();
  for (const k of piece) inPiece.set(k, (inPiece.get(k) ?? 0) + 1);
  const single = new Set(units.filter((_, i) => inPiece.get(piece[i]!) === 1));
  const alone = (r: Hit) => single.has(r);

  const [area, core] = [newPath(), newPath()];
  for (const r of units) (lay(r, area), add(r, core, 0.75 * dpr));
  const set: MarkSet = { light: pick.light, dpr, rows, area, core, edge: area, inner: null, pad: gap / 2 + dpr / 4, tints: [], seams: [], bands: [], pieces: units.length ? inPiece.size : 0, outlined: units.length ? inPiece.size : 0, marks: [], inside: null };

  // folders in their order (one lies over the other), then the rest, one path per colour
  const byColor = [new Map<string, Path2D>(), new Map<string, Path2D>()] as const;
  const into = (of: Map<string, Path2D>, color: string, r: Hit, draw: (r: Hit, out: Path2D) => boolean = add) => {
    let path = of.get(color);
    if (!path) of.set(color, (path = newPath()));
    draw(r, path);
  };
  const colors = rows.map(tintOf);
  rows.forEach((r, i) => {
    const color = colors[i]!.over;
    if (nested && r >= 0 && f.kind[r] === Kind.FOLDER) {
      const path = newPath();
      if (add(r, path)) set.tints.push({ color, path });
    } else into(byColor[0], color, r);
    if (!nested || r < 0 || !(how[f.parent[r]!] ?? 0)) into(byColor[1], colors[i]!.both, r, lay);
  });
  for (const [color, path] of byColor[0]) set.tints.push({ color, path });
  for (const [color, path] of byColor[1]) set.seams.push({ color, path });

  if (pick.light) {
    // the pieces that are large enough get an outline, neighbours counted together: hundreds of
    // scattered files would be nothing but lines otherwise
    const size = new Map<number, number>();
    let all = 0;
    units.forEach((r, i) => {
      const b = g.box(f, r);
      size.set(piece[i]!, (size.get(piece[i]!) ?? 0) + b.major * b.minor);
      all += b.major * b.minor;
    });
    const least = Math.max(EDGE_AREA * dpr * dpr, size.size > FEW ? all * EDGE_SHARE : 0);
    const large = new Set([...size].filter(([, s]) => s >= least).map(([k]) => k));
    const flat = new Map<string, { color: string; path: Path2D; unit: boolean }>();
    rows.forEach((r, i) => {
      const color = colors[i]!.band;
      const u = r < 0 ? 0 : unitOf[r]!;
      if (!color || size.get(piece[u]!)! < BAND_AREA * dpr * dpr) return;
      const unit = units[u] === r;
      const add_ = unit ? lay : add;
      if (nested && r >= 0 && f.kind[r] === Kind.FOLDER) {
        const path = newPath();
        if (add_(r, path)) set.bands.push({ color, path, unit });
        return;
      }
      const key = `${color} ${unit}`;
      let of = flat.get(key);
      if (!of) flat.set(key, (of = { color, path: newPath(), unit }));
      add_(r, of.path);
    });
    set.bands.push(...flat.values());
    if (large.size < size.size) {
      const edge = newPath();
      units.forEach((r, i) => large.has(piece[i]!) && lay(r, edge));
      Object.assign(set, { edge: large.size ? edge : null, outlined: large.size });
    }
    return set;
  }

  // the full ones: each its number, the small ones a ring
  if (inner.length) for (const r of inner) add(r, (set.inner ??= newPath()));
  const edge = newPath();
  // also when the others aren't drawn here; the same one twice is one
  const numbered = pick.rows.filter((r, i) => r === HIT_NONE || pick.rows.indexOf(r) === i).length > 1;
  pick.rows.forEach((hit, i) => {
    let box = g.bounds(f, hit);
    const rim = new Rim(8 * dpr);
    if (!box || pick.rows.indexOf(hit) !== i || !g.path(f, hit, 0, rim)) return;
    if (!nested && hit >= 0)
      for (let r = hit + 1; r < f.count; r++) {
        let p = f.parent[r]!;
        while (p > hit) p = f.parent[p]!;
        if (p !== hit) continue;
        box = union(box, g.bounds(f, r))!;
        g.path(f, r, 0, rim);
      }
    const size = g.box(f, hit);
    const small = size.minor < 10 * dpr && Math.max(size.major, box.w, box.h) < 24 * dpr;
    const ring = small ? { x: box.x + box.w / 2, y: box.y + box.h / 2, r: Math.max(13 * dpr, Math.hypot(box.w, box.h) / 2 + 7 * dpr) } : null;
    set.marks.push({ no: i + 1, hit, box, rim: rim.lines, ring, badge: null });
  });
  // rings that run into each other tell nothing: outlines then
  const rings = set.marks.filter((m) => m.ring);
  const mixed = rings.filter((m) => rings.some((o) => o !== m && Math.hypot(o.ring!.x - m.ring!.x, o.ring!.y - m.ring!.y) < o.ring!.r + m.ring!.r + 4 * dpr));
  for (const m of mixed) m.ring = null;
  const ringed = new Set(set.marks.filter((m) => m.ring).map((m) => m.hit));
  for (const r of units) if (!ringed.has(r)) lay(r, edge);
  set.edge = edge;
  if (numbered) placeBadges(set.marks, f.info.width, f.info.height, dpr);
  return set;
}

/** The numbers: on the block's top left corner (the outline's, wherever a sector has it), another
 *  corner where one is taken; beside a small block, with a line to it. */
export function placeBadges(marks: Mark[], W: number, H: number, dpr: number): void {
  const h = BADGE * dpr;
  const taken: Box[] = [];
  const D = Math.SQRT1_2;
  const ways: [number, number][] = [[-D, -D], [D, -D], [-D, D], [D, D], [0, -1], [-1, 0], [1, 0], [0, 1]];
  for (const m of marks) {
    const w = (m.no > 9 ? 25 : BADGE) * dpr;
    const beside = !!m.ring || Math.min(m.box.w, m.box.h) < 14 * dpr || Math.max(m.box.w, m.box.h) < 40 * dpr;
    let best: { b: Badge; box: Box; cost: number } | null = null;
    for (const [i, [dx, dy]] of (beside ? ways : ways.slice(0, 4)).entries()) {
      const at = m.ring ? { x: m.ring.x + dx * m.ring.r, y: m.ring.y + dy * m.ring.r } : farthest(m.rim, dx, dy);
      const out = beside ? STEM * dpr + h / 2 : 3 * dpr;
      const raw = { x: at.x + dx * out, y: at.y + dy * out };
      const x = Math.max(w / 2 + dpr, Math.min(raw.x, W - w / 2 - dpr));
      const y = Math.max(h / 2 + dpr, Math.min(raw.y, H - h / 2 - dpr));
      const box = { x: x - w / 2, y: y - h / 2, w, h };
      const moved = Math.hypot(x - raw.x, y - raw.y);
      const numbers = taken.filter((b) => overlap(b, box, 2 * dpr)).length;
      const others = marks.filter((o) => o !== m && overlap(o.ring ? ringBox(o.ring) : o.box, box) && !overlap(o.box, m.box)).length;
      const cost = i + numbers * 100 + others * (beside ? 20 : 1.5) + (beside ? moved * 3 : 0);
      if (!best || cost < best.cost) best = { b: { x, y, w, h, stem: beside ? [at, { x: x - dx * (h / 2), y: y - dy * (h / 2) }] : null }, box, cost };
    }
    m.badge = best!.b;
    taken.push(best!.box);
  }
}

const ringBox = (r: { x: number; y: number; r: number }): Box => ({ x: r.x - r.r, y: r.y - r.r, w: 2 * r.r, h: 2 * r.r });

// ------------------------------------------------------------------ where the note goes

export interface NoteRoom {
  /** the picture, CSS px */
  w: number;
  h: number;
  note: { w: number; h: number };
  /** the marks, CSS px */
  marks: Pick<Mark, "box" | "rim" | "ring">[];
  /** what else is not to be covered: the numbers, the filter's floater */
  keep: readonly Box[];
  /** the side the plugin's own page is at: rather not right beside it */
  panel: "left" | "right" | "bottom" | null;
  /** whether something is drawn at a point: rather where nothing is (none given: everywhere) */
  drawn?: (p: Pt) => boolean;
  /** where it is now: it stays there while that will do */
  last?: Pt | null;
}

export interface NotePlace extends Pt {
  /** the line from the note to the only mark; several have their numbers instead */
  line: [Pt, Pt] | null;
}

const EDGE = 10;
const AWAY = 18;
/** Farther from what it is about, a note says nothing about it. */
const FAR = 190;

/** The point of the outline nearest to a box, of equally near ones the one nearest to the middles
 *  of the two. */
function nearest(rim: readonly Pt[][], of: Box, b: Box): { p: Pt; d: number } {
  const mid = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const own = { x: of.x + of.w / 2, y: of.y + of.h / 2 };
  let best = { p: mid, d: Infinity };
  let rank = Infinity;
  for (const line of rim)
    for (const p of line) {
      const d = Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.w), Math.max(b.y - p.y, 0, p.y - b.y - b.h));
      const r = d + 0.02 * Math.hypot(p.x - mid.x, p.y - mid.y) + 0.03 * Math.hypot(p.x - own.x, p.y - own.y);
      if (r < rank) [best, rank] = [{ p, d }, r];
    }
  return best;
}

const circle = (r: { x: number; y: number; r: number }): Pt[][] => {
  const rim = new Rim(4);
  rim.arc(r.x, r.y, r.r, 0, 2 * Math.PI);
  return rim.lines;
};

/** Where the note goes: beside a mark, on none of them, inside the picture; null: nowhere (then
 *  the line above the picture says it). */
export function placeNote(room: NoteRoom): NotePlace | null {
  const { w, h } = room.note;
  if (!room.marks.length || w + 2 * EDGE > room.w || h + 2 * EDGE > room.h) return null;
  const marks = room.marks.map((m) => (m.ring ? { rim: circle(m.ring), box: ringBox(m.ring) } : m));
  const only = marks.length === 1;
  const inside = (v: number, size: number, all: number) => Math.max(EDGE, Math.min(v, all - size - EDGE));

  const spots: { x: number; y: number; cost: number }[] = [];
  for (const m of marks.slice(0, 6)) {
    const { x, y, w: mw, h: mh } = m.box;
    const ys = [y, y + mh / 2 - h / 2, y + mh - h];
    const xs = [x, x + mw / 2 - w / 2, x + mw - w];
    ys.forEach((v, i) => spots.push({ x: x + mw + AWAY, y: v, cost: i }, { x: x - AWAY - w, y: v, cost: 4 + i }));
    xs.forEach((v, i) => spots.push({ x: v, y: y + mh + AWAY, cost: 8 + i }, { x: v, y: y - AWAY - h, cost: 12 + i }));
  }
  // a sector's box can be most of the picture: also anywhere else, nearer is better
  for (let x = EDGE; x + w + EDGE <= room.w; x += 28) for (let y = EDGE; y + h + EDGE <= room.h; y += 28) spots.push({ x, y, cost: 24 });
  if (room.last) spots.push({ ...room.last, cost: -90 });

  const covers = (b: Box): boolean => {
    if (room.keep.some((k) => overlap(k, b, 6))) return true;
    return marks.some((m) => {
      if (!overlap(m.box, b, 6)) return false;
      for (const line of m.rim) for (const p of line) if (p.x > b.x - 6 && p.x < b.x + b.w + 6 && p.y > b.y - 6 && p.y < b.y + b.h + 6) return true;
      for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) if (within(m.rim, { x: b.x + (b.w * i) / 4, y: b.y + (b.h * j) / 4 })) return true;
      return false;
    });
  };
  const cost = (s: { x: number; y: number; cost: number }): { b: Box; p: Pt; d: number; cost: number } => {
    const b = { x: inside(s.x, w, room.w), y: inside(s.y, h, room.h), w, h };
    const near = marks.map((m) => nearest(m.rim, m.box, b));
    let sum = s.cost + near[0]!.d;
    if (!only) sum += near.reduce((t, n) => t + n.d, 0) / near.length;
    if (room.panel && { left: b.x, right: room.w - b.x - w, bottom: room.h - b.y - h }[room.panel] < 40) sum += 30;
    if (room.drawn) for (let i = 0; i <= 4; i++) for (let j = 0; j <= 2; j++) if (room.drawn({ x: b.x + (w * i) / 4, y: b.y + (h * j) / 2 })) sum += 5;
    return { b, p: near[0]!.p, d: Math.min(...near.map((n) => n.d)), cost: sum };
  };
  const best = spots
    .map(cost)
    .sort((a, b) => a.cost - b.cost)
    .find((c) => c.d <= FAR && !covers(c.b));
  if (!best) return null;
  const { b, p } = best;
  if (!only) return { x: b.x, y: b.y, line: null };
  const from = { x: Math.max(b.x, Math.min(p.x, b.x + w)), y: Math.max(b.y, Math.min(p.y, b.y + h)) };
  // not out of a rounded corner
  if (from.y === b.y || from.y === b.y + h) from.x = Math.max(b.x + EDGE, Math.min(from.x, b.x + w - EDGE));
  else from.y = Math.max(b.y + EDGE, Math.min(from.y, b.y + h - EDGE));
  return { x: b.x, y: b.y, line: [from, p] };
}

// ------------------------------------------------------------------ coming and going

export const MARK_FADE_MS = 180;
export const HINT_FADE_MS = 80;
/** The light marks wait this long before they go: the pointer is only between two rows. */
export const HINT_HOLD_MS = 70;

/** A value on its way: asked for at any time, by both draw loops. */
export class Fade {
  private from = 0;
  private to = 0;
  private start = 0;
  private ms = 0;

  at(now: number): number {
    if (now < this.start) return this.from;
    return this.ms > 0 ? this.from + (this.to - this.from) * Math.min(1, (now - this.start) / this.ms) : this.to;
  }
  /** `ms`: how long all the way takes (0: at once, 「减少动画」); `wait`: before it starts. */
  go(to: number, now: number, ms: number, wait = 0): void {
    if (to === this.to) return;
    this.from = this.at(now);
    this.to = to;
    this.start = now + wait;
    this.ms = ms * Math.abs(to - this.from);
  }
  cut(): void {
    this.from = this.to = this.ms = 0;
  }
  moving(now: number): boolean {
    return now < this.start || this.at(now) !== this.to;
  }
  get on(): boolean {
    return this.to > 0;
  }
}
/** Starts fast, ends softly. */
export const eased = (x: number): number => 1 - (1 - x) ** 2;
