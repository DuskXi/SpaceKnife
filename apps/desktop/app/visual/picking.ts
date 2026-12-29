// What the user points to with a frame drawn over a picture (docs/plugins.md, section 5.5). Which
// rows a frame touches each visualization says itself (`VisualGeometry.touches`); which of them are
// meant is the same everywhere.

import type { Box, VisualFrame } from "./types";

/** Of each row: the frame doesn't touch it, a part of it is in the frame, all of it is. */
export const TOUCH = { NONE: 0, PART: 1, WHOLE: 2 } as const;

/** Rows that are rectangles. */
export function touchedRects(f: Pick<VisualFrame, "count"> & Record<"x" | "y" | "w" | "h", ArrayLike<number>>, b: Box): Uint8Array {
  const out = new Uint8Array(f.count);
  if (!(b.w > 0 && b.h > 0)) return out;
  const [r, d] = [b.x + b.w, b.y + b.h];
  for (let i = 0; i < f.count; i++) {
    const [x, y, w, h] = [f.x[i]!, f.y[i]!, f.w[i]!, f.h[i]!];
    if (!(w > 0 && h > 0) || x >= r || y >= d || x + w <= b.x || y + h <= b.y) continue;
    out[i] = x >= b.x && y >= b.y && x + w <= r && y + h <= d ? TOUCH.WHOLE : TOUCH.PART;
  }
  return out;
}

/** What is seen in the frame: a folder that is all in it is one thing; of one that only sticks into it,
 *  what of its contents is touched, the innermost, and itself when none is. */
export function meant(f: Pick<VisualFrame, "count" | "parent">, touched: Uint8Array): number[] {
  // 1: something in it is touched; 2: it is in something that is wholly in the frame
  const about = new Uint8Array(f.count);
  for (let i = 0; i < f.count; i++) {
    if (!touched[i]) continue;
    for (let p = f.parent[i]!; p >= 0; p = f.parent[p]!) {
      if (touched[p] === TOUCH.WHOLE) about[i]! |= 2;
      about[p]! |= 1;
    }
  }
  const out: number[] = [];
  for (let i = 0; i < f.count; i++) if (touched[i] && !(about[i]! & 2) && (touched[i] === TOUCH.WHOLE || !(about[i]! & 1))) out.push(i);
  return out;
}
