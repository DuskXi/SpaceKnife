// What is pointed at elsewhere but has no block of its own, and what only a part of a folder is
// (docs/plugins.md, section 5.6; UI-SPEC UI-VZ-34): the block it is in gets the cover and the bands of
// the light marks as far as its share of the block goes, along the block's own direction, and a
// dashed line around all of it, for the block itself is not it. One or a few say in the block what is
// in there; of many (a filter over the whole picture) the shares alone tell. Pure; lit.ts makes shapes of it.

import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { HintPart } from "@/state/store";

import type { Cell } from "./cells";
import { Kind, Label } from "./frame";
import { hitOfKey } from "./hover";
import { overlap, Rim, within } from "./marks";
import { type Box, HIT_NONE, type Hit, type Pt, type VisualFrame, type VisualGeometry } from "./types";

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

/** What had no room in its block: the block's name, and the words. */
export interface Unsaid {
  at: string;
  what: string;
}

/** The blocks, as cells. */
export interface Parts {
  rows: Hit[];
  /** in the flame graphs, where a folder's contents are drawn beyond it: those of a block of which
   *  all is meant (`part` null). One line goes around it and them */
  beyond: Hit[];
  /** of `rows` and then `beyond`, and which of `rows` each belongs to */
  cells: Cell[];
  of: number[];
  /** the part of each cell that is it; null: not known */
  part: (Cell | null)[];
  labels: string[];
  /** what lies in them (the treemap's nested blocks), and in which */
  nested: Hit[];
  within: number[];
}

/** Which one it is, in a block that isn't it (`view.lit`); how deep, when that is why it has none. */
export function partLabel(i: { name: string; size: number; level: number }, levels: number): string {
  const it = `${i.name} · ${fmtSize(i.size)}`; // (the name gives way where there is little room)
  return i.level > levels ? t("{it}（在第 {level} 层，现在显示 {levels} 层）", { it, level: i.level, levels }) : it;
}

/** More than this many are a picture of shares. */
const FEW = 8;
/** Of many, shares below this are left out. */
const LEAST = 0.02;
/** So long a share is at least, CSS px. */
const STRIP = 7;
/** Of many, blocks narrower than this (CSS px) would be nothing but their outlines. */
const NARROW = 8;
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
export function withinOf(list: readonly (number | HintPart)[] | undefined): Within[] {
  const by = new Map<number, Within>();
  for (const x of list ?? []) {
    const one = typeof x === "number" ? { node: x, part: null, label: "" } : { node: x.node, part: x.part !== null && Number.isFinite(x.part) ? Math.max(0, Math.min(1, x.part)) : null, label: plain(x.label ?? "") };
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

/** The blocks of a hint that are drawn and not lit anyway (`skip`); null: none. One may be the zoom
 *  root, or the block that a folder's small items share. */
export function partsOf<F extends VisualFrame>(g: VisualGeometry<F>, f: F, items: readonly Within[], skip: ReadonlySet<Hit>, dpr: number): Parts | null {
  const picked = new Map<Hit, Within>();
  for (const x of items) {
    const row = hitOfKey(f, x.node);
    if (row !== HIT_NONE && !skip.has(row) && g.cell(f, row)) picked.set(row, x);
  }
  if (picked.size > FEW) {
    const narrow = [...picked.keys()].filter((r) => g.box(f, r).minor < NARROW * dpr);
    if (narrow.length < picked.size) for (const r of narrow) picked.delete(r);
  }
  if (!picked.size) return null;
  const rows = [...picked.keys()].sort((a, b) => a - b);
  const all = rows.map((r) => picked.get(r)!);
  const out: Parts = {
    rows,
    beyond: [],
    of: rows.map((_, i) => i),
    cells: rows.map((r) => g.cell(f, r)!),
    part: rows.map((r, i) => (all[i]!.part === null ? null : g.cell(f, r, all[i]!.part!, STRIP * dpr))), // (without one the dashes alone say it)
    labels: all.map((x) => x.label),
    nested: [],
    within: [],
  };
  const nested = f.layout === "drawlist.v1";
  const of = new Map<Hit, number>(rows.map((r, i) => [r, i]));
  for (let i = 0; i < f.count; i++) {
    const at = of.get(f.parent[i]!);
    if (at === undefined || skip.has(i) || of.has(i) || (!nested && all[at]!.part !== null)) continue;
    const cell = g.cell(f, i);
    if (!cell) continue;
    of.set(i, at);
    if (nested) (out.nested.push(i), out.within.push(at));
    else (out.beyond.push(i), out.cells.push(cell), out.part.push(null), out.of.push(at));
  }
  return out;
}

/** What is written, and where; of many nothing is. */
export function wordsOf<F extends VisualFrame>(g: VisualGeometry<F>, f: F, p: Parts, dpr: number, measure: (text: string) => number): { chips: Chip[]; left: Unsaid[] } {
  const many = p.rows.length > FEW;
  const out = { chips: [] as Chip[], left: [] as Unsaid[] };
  p.rows.forEach((r, i) => {
    const label = p.labels[i]!;
    // (the folder that a merged block belongs to has the name)
    const of = r >= 0 && f.kind[r]! >= Kind.SMALL ? f.parent[r]! : r;
    if (!label) return;
    const chip = !many && out.chips.length < CHIPS ? chipOf(g, f, r, label, dpr, out.chips, p.part[i]!, measure) : null;
    if (chip) out.chips.push(chip);
    else out.left.push({ at: plain((of >= 0 ? f.names[of] : f.info.breadcrumb.at(-1)?.label) ?? ""), what: label });
  });
  return out;
}

/** Kept apart from what is around it, whichever way it is written. */
const apart = (text: string): string => `\u2068${text}\u2069`;
/** The program's words about what is in a block; `at`: its name, where the block isn't at hand. */
export const said = (what: string, at = ""): string => (at ? t("{name} 里面：{what}", { name: apart(at), what: apart(what) }) : t("里面：{what}", { what: apart(what) }));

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
function chipOf<F extends VisualFrame>(g: VisualGeometry<F>, f: F, r: Hit, label: string, dpr: number, taken: readonly Box[], part: Cell | null, measure: (text: string) => number): Chip | null {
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
  const busy: Box[] = [mid ? turned(mid, polar) : { x: b.x, y: b.y, w: r < 0 || f.names[r] ? own(r, b) : 0, h: (f.kind[r] === Kind.FOLDER ? 20 : 34) * dpr }];
  // a strip that the words would hide
  if (part && !polar && Math.min(part[2] - part[0], part[3] - part[1]) < h + 2 * off) busy.push({ x: part[0], y: part[1], w: part[2] - part[0], h: part[3] - part[1] });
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
