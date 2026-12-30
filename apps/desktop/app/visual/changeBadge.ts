// Where the badge of what changed goes in a comparison (「新增」「已删除」「搬走」「搬来」; UI-W6-16,
// UI-W6-44): on neither the name nor the size. Where its words find no room it is a small mark, and
// without room for that there is none: the hover card says it. Pure; treemap/text.ts draws it.
// The words are measured by eye here (they are fitted when they are drawn), rather a bit too wide.

import { badgeRoom, type ChangeBadge } from "@/lib/diff";
import type { TagItem, TextItem } from "@/treemap/paint";

import type { Box, Pt } from "./types";

const TURN = 2 * Math.PI;
/** The badge and the small mark, CSS px. */
export const BADGE_H = 15;
export const MINI = 12;
/** Between it and the words, and to the block's edge. */
const APART = 2;
const EDGE = 3;

const widthOf = (badge: ChangeBadge): number => badgeRoom(badge) - 8;
const pxOf = (font: string): number => parseFloat(/([\d.]+)px/.exec(font)?.[1] ?? "11");
const wide = (text: string, px: number): number => [...text].reduce((w, c) => w + (c > "\u2e7f" ? 1 : 0.62) * px, 0);
/** How far the letters go below their line: digits and capitals don't. */
const below = (text: string, px: number): number => (/[gjpqyQ,;()[\]{}_\u2e80-\uffff]/.test(text) ? 0.25 : 0.05) * px;
const overlap = (a: Box, b: Box, room: number): boolean => a.x < b.x + b.w + room && b.x < a.x + a.w + room && a.y < b.y + b.h + room && b.y < a.y + a.h + room;

type Spot = Pick<TagItem, "x" | "y" | "mini">;

/** In a block or a bar with these lines in it (and a tag marker in its corner). */
export function badgeInBlock(b: Box, lines: readonly TextItem[], tag: boolean, badge: ChangeBadge, dpr: number): Spot | null {
  const taken = lines.map((l): Box => {
    const px = pxOf(l.font);
    return { x: l.x, y: l.y - 0.8 * px, w: Math.max(0, Math.min(l.maxWidth, wide(l.text, px))), h: 0.8 * px + below(l.text, px) };
  });
  if (tag) taken.push({ x: b.x + b.w - 18 * dpr, y: b.y + 4 * dpr, w: 14 * dpr, h: 14 * dpr });
  const last = lines.length ? taken[lines.length - 1]! : null;
  const above = lines.length > 1 ? taken[lines.length - 2]! : null;
  for (const mini of [false, true]) {
    const [w, h] = (mini ? [MINI, MINI] : [widthOf(badge), BADGE_H]).map((v) => v * dpr) as [number, number];
    const spots: Pt[] = [{ x: b.x + 6 * dpr, y: b.y + b.h - (mini ? 4 : 6) * dpr - h }];
    // after the size, on its line, if need be a little lower
    if (last) spots.push({ x: last.x + last.w + 6 * dpr, y: Math.max(last.y + (last.h - h) / 2, above ? above.y + above.h + APART * dpr : 0) });
    for (const p of spots) {
      const box = { ...p, w, h };
      if (p.x + w > b.x + b.w - EDGE * dpr || p.y < b.y + EDGE * dpr || p.y + h > b.y + b.h - EDGE * dpr) continue;
      if (!taken.some((t) => overlap(box, t, APART * dpr))) return mini ? { ...p, mini } : p;
    }
  }
  return null;
}

export interface Sector {
  cx: number;
  cy: number;
  r0: number;
  r1: number;
  /** where it begins and ends, in turns */
  t0: number;
  t1: number;
  /** left free between two, px */
  gap: number;
}
/** A label as it is drawn: from (x, y), turned by `rot`. */
export interface Turned {
  x: number;
  y: number;
  rot: number;
  align: "left" | "center" | "right";
  maxWidth: number;
  lines: readonly { text: string; font: string; dy: number }[];
  icon?: { room: number };
}

/** In a sector: nearest to its middle line, from the inner arc outwards; else a small mark; at last
 *  that on the outer arc, half of it beyond. */
export function badgeInSector(s: Sector, label: Turned | null, badge: ChangeBadge, dpr: number): Spot | null {
  const mid = (s.t0 + s.t1) / 2;
  const half = ((s.t1 - s.t0) / 2) * TURN;
  const at = (r: number, t: number): Pt => ({ x: s.cx + r * Math.sin(t * TURN), y: s.cy - r * Math.cos(t * TURN) });
  const words = label && boxOf(label);
  const onWords = (c: Pt, w: number, h: number): boolean => !!label && !!words && meet(c, w / 2 + APART * dpr, h / 2 + APART * dpr, label, words);
  const inside = (c: Pt, w: number, h: number): boolean =>
    [-1, 0, 1].every((i) =>
      [-1, 0, 1].every((j) => {
        const [dx, dy] = [c.x + (i * w) / 2 - s.cx, c.y + (j * h) / 2 - s.cy];
        const r = Math.hypot(dx, dy);
        if (r < s.r0 + EDGE * dpr || r > s.r1 - EDGE * dpr) return false;
        if (half >= Math.PI) return true;
        let off = Math.abs(Math.atan2(dx, -dy) - mid * TURN) % TURN;
        if (off > Math.PI) off = TURN - off;
        return (half - off) * r >= s.gap / 2 + EDGE * dpr;
      }),
    );
  for (const mini of [false, true]) {
    const [w, h] = (mini ? [MINI, MINI] : [widthOf(badge), BADGE_H]).map((v) => v * dpr) as [number, number];
    for (let k = 0; k <= 2 * SIDE; k++) {
      const side = (k % 2 ? 1 : -1) * Math.ceil(k / 2); // 0, 1, -1, 2, -2 …
      for (let i = 0; i <= RINGS; i++) {
        const r = s.r0 + ((s.r1 - s.r0) * (i + 1)) / (RINGS + 2);
        // (not further round than it takes to pass the words)
        const c = at(r, mid + ((side / SIDE) * Math.min(half, (0.5 * (label?.maxWidth ?? 0) + w) / r)) / TURN);
        if (inside(c, w, h) && !onWords(c, w, h)) return { x: c.x - w / 2, y: c.y - h / 2, ...(mini ? { mini } : {}) };
      }
    }
  }
  const [c, m] = [at(s.r1, mid), MINI * dpr];
  return onWords(c, m, m) ? null : { x: c.x - m / 2, y: c.y - m / 2, mini: true };
}
const SIDE = 6;
const RINGS = 8;

/** What the words take, in the label's own directions. */
function boxOf(l: Turned): Box {
  let [w, y0, y1] = [0, Infinity, -Infinity];
  l.lines.forEach((line, k) => {
    const px = pxOf(line.font);
    w = Math.max(w, wide(line.text, px) + (k === 0 ? (l.icon?.room ?? 0) : 0));
    [y0, y1] = [Math.min(y0, line.dy - 0.8 * px), Math.max(y1, line.dy + below(line.text, px))];
  });
  w = Math.min(w, l.maxWidth);
  return { x: l.align === "center" ? -w / 2 : l.align === "left" ? 0 : -w, y: y0, w, h: y1 - y0 };
}
/** Whether an upright box around `c` and the turned words lie over each other. */
function meet(c: Pt, hw: number, hh: number, l: Turned, b: Box): boolean {
  const [cos, sin] = [Math.cos(l.rot), Math.sin(l.rot)];
  const [mx, my] = [b.x + b.w / 2, b.y + b.h / 2];
  // from the middle of the words to that of the box
  const [dx, dy] = [c.x - (l.x + mx * cos - my * sin), c.y - (l.y + mx * sin + my * cos)];
  const [ac, as] = [Math.abs(cos), Math.abs(sin)];
  return (
    Math.abs(dx) < hw + (b.w / 2) * ac + (b.h / 2) * as &&
    Math.abs(dy) < hh + (b.w / 2) * as + (b.h / 2) * ac &&
    Math.abs(dx * cos + dy * sin) < b.w / 2 + hw * ac + hh * as &&
    Math.abs(-dx * sin + dy * cos) < b.h / 2 + hw * as + hh * ac
  );
}
