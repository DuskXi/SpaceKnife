// What is pointed at elsewhere but has no block of its own, and what only a part of a folder is
// (docs/plugins.md, section 5.6; UI-SPEC UI-VZ-34): the block it is in gets the cover and the bands of
// the light marks as far as its share of the block goes, along the block's own direction, and a
// dashed line around all of it, for the block itself is not it. One or a few say in the block what is
// in there; of many (a filter over the whole picture) the shares alone tell. Pure; markPaint.ts draws.

import { tokens } from "@design/tokens";

import { t } from "@/lib/i18n";
import type { Inside } from "@/state/store";
import { blockRadius } from "@/treemap/paint";

import { Kind, Label } from "./frame";
import { type NewPath, overlap, Rim, rounded, type Tint, within } from "./marks";
import type { Box, Hit, PathSink, Pt, VisualFrame, VisualGeometry } from "./types";

/** One block that something is in. */
export interface Within {
  node: number;
  /** 0–1; null: not known, only that it is in there */
  part: number | null;
  /** what is in there; "" where nothing is said */
  label: string;
}

export interface Chip extends Box {
  text: string;
}

export interface InsideSet {
  /** a whole picture of them: thinner lines, no words */
  many: boolean;
  /** the blocks */
  area: Path2D;
  /** their outlines, half the dashed line inside */
  frame: Path2D;
  /** the part of each that is it */
  strips: Path2D;
  /** the colours on the rows, as in `MarkSet`: laid on `strips` only, a little of the first elsewhere */
  tints: { color: string; path: Path2D }[];
  bands: { color: string; path: Path2D }[];
  chips: Chip[];
  /** the words that had no room, and the block they are about */
  left: { at: string; what: string }[];
  /** where the blocks are: nothing is to lie over them (none of many) */
  boxes: Box[];
}

/** More than this many are a picture of shares. */
const FEW = 8;
/** Of many, shares below this are left out. */
const LEAST = 0.02;
/** So long a share is at least, CSS px. */
const STRIP = 7;
/** Of many, blocks narrower than this (CSS px) would be nothing but their outlines. */
const NARROW = 8;
/** Bands only on blocks of this size (CSS px²), as on the light marks. */
const BAND_AREA = 1600;
const CHIPS = 6;
const CHIP = { h: 20, pad: 7, off: 6 };
/** A name is not cut shorter than this. */
const NAME = 7;

/** Text as text: no line breaks, nothing unseen, nothing that turns the direction of the rest. */
const plain = (text: string): string => {
  const seen = text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");
  return [...seen.trim()].slice(0, 200).join("");
};

/** The blocks of a hint, one entry each; of many the smallest shares are left out. */
export function withinOf(list: readonly Inside[] | undefined): Within[] {
  const by = new Map<number, Within>();
  for (const x of list ?? []) {
    const one = typeof x === "number" ? { node: x, part: null, label: "" } : { node: x.node, part: Number.isFinite(x.part) ? Math.max(0, Math.min(1, x.part)) : null, label: plain(x.label ?? "") };
    const was = by.get(one.node);
    if (!was) by.set(one.node, one);
    else {
      if (one.part !== null) was.part = Math.min(1, (was.part ?? 0) + one.part);
      was.label ||= one.label;
    }
  }
  const all = [...by.values()];
  return all.length <= FEW ? all : all.filter((x) => x.label || x.part === null || x.part >= LEAST);
}

/** 「events.jsonl · 9.7 GB」 in `max` px: the name gives way in its middle (its beginning and its
 *  ending tell most), what is after the last dot stays; null: no room for that much. */
export function shorten(label: string, max: number, measure: (text: string) => number): string | null {
  if (measure(label) <= max) return label;
  const dot = label.lastIndexOf(" · ");
  const [name, tail] = dot > 0 ? [[...label.slice(0, dot)], label.slice(dot)] : [[...label], ""];
  const cut = (n: number) => `${name.slice(0, Math.ceil(n * 0.6)).join("")}…${name.slice(name.length - Math.floor(n * 0.4)).join("")}${tail}`;
  let [lo, hi] = [0, name.length - 1];
  while (lo < hi) {
    const n = (lo + hi + 1) >> 1;
    if (measure(cut(n)) <= max) lo = n;
    else hi = n - 1;
  }
  return lo >= NAME ? cut(lo) : null;
}

/** Everything there is to draw of blocks that something is in; null when none of them is drawn.
 *  `skip`: rows that are lit as they are. `measure`: the width of a chip's text, device px. */
export function insideSet<F extends VisualFrame>(
  g: VisualGeometry<F>,
  f: F,
  items: readonly Within[],
  skip: ReadonlySet<Hit>,
  dpr: number,
  tintOf: (hit: Hit) => Tint,
  measure: (text: string) => number,
  newPath: NewPath,
): InsideSet | null {
  const T = tokens.treemap.geometry;
  const nested = f.layout === "drawlist.v1";
  const picked = new Map<Hit, Within>();
  for (const x of items) {
    const row = f.rowOf(x.node);
    if (row >= 0 && !skip.has(row)) picked.set(row, x);
  }
  if (!picked.size) return null;
  if (picked.size > FEW) {
    const narrow = [...picked.keys()].filter((r) => g.box(f, r).minor < NARROW * dpr);
    if (narrow.length < picked.size) for (const r of narrow) picked.delete(r);
  }
  const add = (r: Hit, out: Path2D, inset = 0) => g.path(f, r, inset, rounded(out, (nested ? blockRadius(f.kind[r]!, T) : T.fileRadius) * dpr - inset));
  const set: InsideSet = { many: picked.size > FEW, area: newPath(), frame: newPath(), strips: newPath(), tints: [], bands: [], chips: [], left: [], boxes: [] };

  for (const r of picked.keys()) {
    add(r, set.area);
    add(r, set.frame, dpr);
    if (!set.many) set.boxes.push(...[g.bounds(f, r)].filter((b) => b !== null));
  }
  // An open folder's own blocks are there to be seen: what has none is in the one of its small items
  const smalls = new Map<Hit, Hit>();
  if (nested) for (let i = 0; i < f.count; i++) if (f.kind[i] === Kind.SMALL && picked.has(f.parent[i]!)) smalls.set(f.parent[i]!, i);
  const cut = (r: Hit, out: PathSink) => {
    const { part } = picked.get(r)!;
    if (part === null) return; // the dashes alone say it
    const s = smalls.get(r);
    if (s === undefined) g.slice(f, r, part, STRIP * dpr, out);
    else g.slice(f, s, Math.min(1, (part * Number(f.size[r]!)) / Math.max(1, Number(f.size[s]!))), STRIP * dpr, out);
  };
  for (const r of picked.keys()) cut(r, set.strips);

  // the colours of the blocks and, in the treemap, of what lies in them: a folder first
  const how = new Uint8Array(f.count);
  const flat = [new Map<string, Path2D>(), new Map<string, Path2D>()] as const;
  const boxes: InsideSet["tints"] = [];
  const bandBoxes: InsideSet["bands"] = [];
  for (let r = 0; r < f.count; r++) {
    const p = f.parent[r]!;
    if (skip.has(r)) continue;
    if (!picked.has(r) && !(nested && p >= 0 && how[p])) continue;
    how[r] = 1;
    const { over, band } = tintOf(r);
    const size = g.box(f, r);
    const banded = band && (!picked.has(r) || size.major * size.minor >= BAND_AREA * dpr * dpr);
    if (nested && f.kind[r] === Kind.FOLDER) {
      const path = newPath();
      add(r, path);
      boxes.push({ color: over, path });
      if (banded) bandBoxes.push({ color: band, path });
      continue;
    }
    for (const [i, color] of [over, banded ? band : ""].entries()) {
      if (!color) continue;
      let path = flat[i]!.get(color);
      if (!path) flat[i]!.set(color, (path = newPath()));
      add(r, path);
    }
  }
  const rest = (m: Map<string, Path2D>) => [...m].map(([color, path]) => ({ color, path }));
  set.tints = [...boxes, ...rest(flat[0])];
  set.bands = [...bandBoxes, ...rest(flat[1])];

  for (const [r, { label }] of picked) {
    if (!label) continue;
    const strip = new Rim(8 * dpr);
    cut(r, strip);
    const chip = !set.many && set.chips.length < CHIPS ? chipOf(g, f, r, label, dpr, set.chips, strip, measure) : null;
    if (chip) set.chips.push(chip);
    else set.left.push({ at: plain(f.names[r] ?? ""), what: label });
  }
  return set;
}

/** Kept apart from what is around it, whichever way it is written. */
const apart = (text: string): string => `\u2068${text}\u2069`;
/** The program's words about what is in a block; `at`: its name, where the block isn't at hand. */
export const said = (what: string, at = ""): string => (at ? t("{name} 里面：{what}", { name: apart(at), what: apart(what) }) : t("里面：{what}", { what: apart(what) }));

const boxOf = (points: readonly Pt[]): Box | null => {
  if (!points.length) return null;
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};

/** Where a note of `w` × `h` goes in the lower corners of the picture, not over `boxes`: on the left
 *  or the right, and else as little up as it takes. */
export function cornerOf(boxes: readonly Box[], W: number, H: number, w: number, h: number): { right: boolean; up: number } {
  const lift = (x: number): number => {
    let up = 0;
    for (let i = 0; i <= boxes.length; i++) {
      const hit = boxes.filter((b) => overlap(b, { x, y: H - up - h, w, h }));
      if (!hit.length) return up;
      up = H - Math.min(...hit.map((b) => b.y));
      if (up + h > H) return Infinity;
    }
    return Infinity;
  };
  const [l, r] = [lift(0), lift(W - w)];
  return { right: r < l, up: Math.min(l, r) < Infinity ? Math.min(l, r) : 0 };
}

/** Where a block has room for the words: not on its own label nor on other words. */
function chipOf<F extends VisualFrame>(g: VisualGeometry<F>, f: F, r: Hit, label: string, dpr: number, taken: readonly Box[], strip: Rim, measure: (text: string) => number): Chip | null {
  const b = g.bounds(f, r);
  const rim = new Rim(8 * dpr);
  if (!b || !g.path(f, r, 0, rim)) return null;
  const h = CHIP.h * dpr;
  const off = CHIP.off * dpr;
  const beside = 2 * CHIP.pad * dpr + measure(said(""));
  const polar = f.info.geometry?.kind === "polar" ? f.info.geometry : null;
  // the name and size of the block, and of those in it
  const own = (i: Hit, of: Box) => Math.min(of.w, Math.max(measure(f.names[i] ?? ""), 60 * dpr) + 14 * dpr);
  const mid = polar && g.anchor(f, r, "label");
  const turned = (m: Pt, c: { cx: number; cy: number }): Box => {
    // along the ring, or out from the middle
    const d = Math.hypot(m.x - c.cx, m.y - c.cy) || 1;
    const out = [Math.abs(m.x - c.cx) / d, Math.abs(m.y - c.cy) / d] as const;
    const [i, j] = f.label[r]! & Label.RADIAL ? out : [out[1], out[0]];
    const [w, h] = [own(r, b) * i + 36 * dpr * j, own(r, b) * j + 36 * dpr * i];
    return { x: m.x - w / 2, y: m.y - h / 2, w, h };
  };
  const busy: Box[] = [mid ? turned(mid, polar) : { x: b.x, y: b.y, w: f.names[r] ? own(r, b) : 0, h: (f.kind[r] === Kind.FOLDER ? 20 : 34) * dpr }];
  // a strip that the words would hide
  const thin = polar ? null : boxOf(strip.lines.flat());
  if (thin && Math.min(thin.w, thin.h) < h + 2 * off) busy.push(thin);
  const held = new Set([r]);
  if (f.layout === "drawlist.v1")
    for (let i = r + 1; i < f.count; i++) {
      if (!held.has(f.parent[i]!)) continue;
      held.add(i);
      const of = f.label[i] || f.kind[i]! >= Kind.SMALL ? g.bounds(f, i) : null;
      if (of && Math.min(of.w, of.h) >= 14 * dpr) busy.push({ x: of.x, y: of.y, w: own(i, of), h: Math.min(of.h, 34 * dpr) });
    }
  for (const room of [b.w - 2 * off, (b.w - 2 * off) * 0.66, b.w - own(r, b) - 2 * off]) {
    const text = shorten(label, Math.min(room, 300 * dpr) - beside, measure);
    if (!text) continue;
    const w = beside + measure(text);
    // from the bottom up, from the left
    const spots: Pt[] = [];
    const n = polar ? 16 : 8;
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) spots.push({ x: b.x + off + ((b.w - 2 * off - w) * i) / n, y: b.y + b.h - off - h - ((b.h - 2 * off - h) * j) / n });
    for (const at of spots) {
      const box = { ...at, w, h };
      const corners = [0, 0.5, 1].flatMap((i) => [0, 1].map((j) => ({ x: at.x - 2 * dpr + (w + 4 * dpr) * i, y: at.y - 2 * dpr + (h + 4 * dpr) * j })));
      if (corners.every((p) => within(rim.lines, p)) && !busy.some((o) => overlap(o, box)) && !taken.some((o) => overlap(o, box, 4 * dpr))) return { ...box, text };
    }
  }
  return null;
}
