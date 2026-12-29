// What a plugin points out in the picture (docs/plugins.md, section 5.2; UI-SPEC UI-VZ-33): which
// blocks are lit, which of them hang together, their numbers, and where the note goes. Two weights:
// the full marks of `show` (numbered, with a note, they stay) and the light ones of a row of a chart
// the pointer is on (`hint`: neither numbers nor a note, there and gone at once). Pure: the cells come
// from the component's geometry, so blocks, bars and sectors are treated alike; cells.ts says what
// hangs together, lit.ts makes shapes of it, markLayer.ts draws them.
//
//   const set = markSet(geometry, frame, { rows, light: true }, dpr, ink);
//
// `rows` are rows of this frame (HIT_NONE for what isn't drawn: it only takes its number with it).

import { tokens } from "@design/tokens";

import { blockRadius, type RGBA } from "@/treemap/paint";

import { type Cell, piecesOf, type Space } from "./cells";
import { Kind } from "./frame";
import { hitOfKey } from "./hover";
import { type Chip, partsOf, type Unsaid, type Within, wordsOf } from "./inside";
import { type Pen, putDashes, putLit, putOutline, putParts, reachOf, Shapes, thick, type Tier, tierOf, type Tint, weightOf } from "./lit";
import { type Box, HIT_NONE, HIT_ROOT, type Hit, type PathSink, type Pt, type VisualFrame, type VisualGeometry } from "./types";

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
  space: Space;
  /** all that is lit, parents first */
  rows: Hit[];
  /** each row of the frame: 0 under the veil, 1 lit, 2 only near what is lit */
  how: Uint8Array;
  /** what is drawn, and the part of the picture it takes (null: nothing) */
  shapes: Shapes;
  box: Box | null;
  /** how many pieces it falls into, and how strong each one's line is */
  pieces: number;
  tier: Tier;
  marks: Mark[];
  /** with the light ones: what is in blocks (inside.ts) */
  chips: Chip[];
  left: Unsaid[];
  /** where it is lit: nothing is to lie over that (none of many) */
  boxes: Box[];
  /** the rest is under a veil; not when all that can be said is that it is somewhere in the picture */
  veiled: boolean;
}

/** Bands only on a piece of this size (CSS px²): on a smaller one they would be spots. */
const BAND_AREA = 1600;
/** So much of a folder has to be drawn and lit for the folder to be lit as a whole. */
const ALL_OF_IT = 0.95;
const BADGE = 18;
const STEM = 9;

// ------------------------------------------------------------------ outlines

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

// ------------------------------------------------------------------ the marks

/** The folders all of whose contents are lit, drawn and nearly all of it: they are lit themselves. */
function whole(f: VisualFrame, how: Uint8Array): void {
  const all = new Uint8Array(f.count).fill(1);
  const sum = new Float64Array(f.count);
  const has = new Uint8Array(f.count);
  // children come after their parents: from the end each folder's contents are known when it comes
  for (let i = f.count - 1; i >= 0; i--) {
    if (!how[i] && f.kind[i] === Kind.FOLDER && has[i] && all[i] && sum[i]! >= ALL_OF_IT * Number(f.size[i]!)) how[i] = 1;
    const p = f.parent[i]!;
    if (p < 0) continue;
    has[p] = 1;
    sum[p]! += Number(f.size[i]!);
    if (!how[i]) all[p] = 0;
  }
}

export interface MarkInk {
  accent: RGBA;
  /** the opposite shade */
  ink: RGBA;
  tintOf: (hit: Hit) => Tint;
  /** the width of the words in a block, device px */
  measure: (text: string) => number;
}

/** Everything there is to draw of a pick. `was`: the tier of what was lit just before. */
export function markSet<F extends VisualFrame>(g: VisualGeometry<F>, f: F, pick: MarkPick, dpr: number, ink: MarkInk, was: Tier | null = null, shapes = new Shapes()): MarkSet {
  const nested = f.layout === "drawlist.v1"; // the treemap draws a folder's blocks inside it
  const T = tokens.treemap.geometry;
  const radius = (r: Hit) => (nested && r >= 0 ? blockRadius(f.kind[r]!, T) : T.fileRadius) * dpr;
  const space = g.space(f);

  // rows come before their children: one pass takes what lies in the picked ones along
  const how = new Uint8Array(f.count);
  const picked = new Uint8Array(f.count);
  for (const r of pick.rows) if (r >= 0 && r < f.count) how[r] = picked[r] = 1;
  for (let i = 0; i < f.count; i++) if (!how[i] && f.parent[i]! >= 0 && how[f.parent[i]!]) how[i] = 1;
  if (pick.light) whole(f, how);

  const rows: Hit[] = [];
  const units: Hit[] = [];
  const cells: Cell[] = [];
  const inner: Hit[] = [];
  const within: Hit[] = [];
  const unit = (r: Hit) => {
    const c = g.cell(f, r);
    if (c) (units.push(r), cells.push(c));
  };
  if (pick.rows.includes(HIT_ROOT) && g.bounds(f, HIT_ROOT)) (rows.push(HIT_ROOT), unit(HIT_ROOT));
  for (let i = 0; i < f.count; i++) {
    if (!how[i]) continue;
    rows.push(i);
    const held = f.parent[i]! >= 0 && how[f.parent[i]!]! > 0;
    if (picked[i] && held) inner.push(i);
    if (!nested || !held) unit(i);
    else within.push(i);
  }
  const pieces = piecesOf(space, cells);
  const parts = pick.inside?.length ? partsOf(g, f, pick.inside, new Set(rows), dpr) : null;

  const small = [...cells, ...(parts?.cells ?? [])].map((c) => thick(space, c) / dpr).sort((a, b) => a - b);
  const count = pieces.count + (parts?.rows.length ?? 0);
  const tier = tierOf(count, small[small.length >> 1] ?? 0, was);
  const weight = weightOf(tier, pick.light, dpr);
  const pen: Pen = { accent: ink.accent, ink: ink.ink, weight };

  // the area of each piece: no bands on crumbs
  const area = new Float64Array(pieces.count);
  units.forEach((r, i) => {
    const b = g.box(f, r);
    area[pieces.of[i]!]! += b.major * b.minor;
  });
  const wide = (a: number) => a >= BAND_AREA * dpr * dpr;

  shapes.reset();
  const nests = (r: Hit) => ({ cell: g.cell(f, r)!, radius: radius(r), tint: ink.tintOf(r) });
  if (parts) {
    const own = [...parts.rows, ...parts.beyond];
    putParts(shapes, space, { pieces: piecesOf(space, parts.cells, parts.of), radius: (i) => radius(own[i]!), tint: (i) => ink.tintOf(own[i]!), nested: parts.nested.map(nests), own: parts.cells, part: parts.part, within: parts.within }, pen, (i) => wide(g.box(f, own[i]!).major * g.box(f, own[i]!).minor), dpr);
  }
  // Within a folder that is lit, what lies side by side runs together as well: to the middle of the
  // gaps, within the folder's own edge and under its header. (Full marks leave it its blocks.)
  const by = Math.ceil(space.gapX / 2);
  const run = (r: Hit) => {
    const n = nests(r);
    const c = n.cell;
    return pick.light && f.kind[r] !== Kind.FOLDER ? { ...n, cell: [c[0] - by, c[1] - by, c[2] + by, c[3] + by] as const, radius: 0 } : n;
  };
  putLit(shapes, space, { pieces, radius: (i) => radius(units[i]!), tint: (i) => ink.tintOf(units[i]!), nested: within.filter((r) => g.cell(f, r)).map(run) }, pen, (p) => wide(area[p]!));
  if (!pick.light && inner.length) {
    // one within another: a line of its own
    const own = inner.map((r) => g.cell(f, r)).filter((c) => c !== null);
    putOutline(shapes, space, piecesOf(space, own), pen);
  }
  // somewhere in the folder that fills the treemap, which has no block there
  const all = nested && !units.length && !parts && pick.inside?.find((x) => hitOfKey(f, x.node) === HIT_ROOT);
  if (all) putDashes(shapes, space, piecesOf(space, [[0, 0, space.w, space.h]]), pen, dpr);
  const box = all ? { x: 0, y: 0, w: space.w, h: space.h } : reachOf(space, [...pieces.wide, ...(parts?.cells ?? [])], weight.glow + space.gapY + 1);
  if (parts) for (const r of [...parts.rows, ...parts.beyond, ...parts.nested]) how[r] = 2;
  const set: MarkSet = { light: pick.light, dpr, space, rows, how, shapes, box, pieces: pieces.count, tier, marks: [], chips: [], left: [], boxes: [], veiled: rows.length > 0 || !!parts };
  if (parts) Object.assign(set, wordsOf(g, f, parts, dpr, ink.measure));
  if (pick.light && count <= 8) set.boxes = [...units, ...(parts?.rows ?? []), ...(parts?.beyond ?? [])].map((u) => g.bounds(f, u)).filter((b) => b !== null);
  if (all && all.label) set.left = [{ at: f.info.breadcrumb.at(-1)?.label ?? "", what: all.label }];
  if (!pick.light) numbers(g, f, pick, set, nested);
  return set;
}

/** Marks of one picture in the next one, where it isn't known yet what they are: which rows lie where
 *  they are. */
export function carryRows<F extends VisualFrame>(g: VisualGeometry<F>, from: F, how: Uint8Array, to: F): Uint8Array {
  const at = new Map<string, number>();
  for (let i = 0; i < from.count; i++) if (how[i]) at.set(String(g.cell(from, i)), how[i]!);
  return Uint8Array.from({ length: to.count }, (_, i) => {
    const same = at.get(String(g.cell(to, i)));
    if (same !== undefined) return same;
    const p = g.anchor(to, i, "label");
    const was = p ? g.hitTest(from, p.x, p.y) : HIT_NONE;
    return was >= 0 ? how[was]! : 0;
  });
}

/** The full ones: each its number, the small ones a ring. */
function numbers<F extends VisualFrame>(g: VisualGeometry<F>, f: F, pick: MarkPick, set: MarkSet, nested: boolean): void {
  const { dpr } = set;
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
  if (numbered) placeBadges(set.marks, f.info.width, f.info.height, dpr);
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
  /** where it is now: rather there again; `stay`: nowhere else while that will do */
  last?: Pt | null;
  stay?: boolean;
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
  const will = (c: ReturnType<typeof cost>) => c.d <= FAR && !covers(c.b);
  const last = room.stay && room.last ? cost({ ...room.last, cost: 0 }) : null;
  const best =
    last && will(last)
      ? last
      : spots
          .map(cost)
          .sort((a, b) => a.cost - b.cost)
          .find(will);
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
