// drawlist.v1 geometry: nested rectangles, folders as boxes with their children inside. There is no
// root row: the zoom root fills the canvas and is not drawn on its own (HIT_ROOT never hits).

import { tokens } from "@design/tokens";

import { hitTest, Kind } from "@/treemap/frame";

import { touchedRects } from "../picking";
import type { Box, RectFrame, VisualGeometry } from "../types";

/** A block this many times as wide as it is high is cut from the left. */
const FLAT = 2.5;

function bounds(f: RectFrame, hit: number): Box | null {
  if (hit < 0 || hit >= f.count) return null;
  return { x: f.x[hit]!, y: f.y[hit]!, w: f.w[hit]!, h: f.h[hit]! };
}

export const treemapGeometry: VisualGeometry<RectFrame> = {
  hitTest: (f, px, py) => hitTest(f, px, py),
  bounds,
  anchor(f, hit, slot) {
    const b = bounds(f, hit);
    if (!b) return null;
    const dpr = f.info.dpr;
    // the label at the centre; a tag marker at the top right (where paint puts a file's); a badge
    // against the bottom-right corner
    if (slot === "label") return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    if (slot === "tag") return b.w >= 22 * dpr && b.h >= 18 * dpr ? { x: b.x + b.w - 18 * dpr, y: b.y + 4 * dpr } : null;
    return { x: b.x + b.w, y: b.y + b.h };
  },
  box(f, hit) {
    const b = bounds(f, hit);
    return b ? { major: Math.max(b.w, b.h), minor: Math.min(b.w, b.h) } : { major: 0, minor: 0 };
  },
  path(f, hit, inset, out) {
    const b = bounds(f, hit);
    if (!b) return false;
    out.rect(b.x + inset, b.y + inset, Math.max(1, b.w - 2 * inset), Math.max(1, b.h - 2 * inset));
    return true;
  },
  cell(f, hit, part = 1, least = 0) {
    const b = bounds(f, hit);
    if (!b || !(b.w > 0 && b.h > 0)) return null;
    // like a level: blocks side by side can be compared, and their names are at the top
    const flat = b.w > FLAT * b.h;
    const long = flat ? b.w : b.h;
    const n = Math.min(long, Math.round(Math.max(least, long * part)));
    return flat ? [b.x, b.y, b.x + n, b.y + b.h] : [b.x, b.y + b.h - n, b.x + b.w, b.y + b.h];
  },
  space(f) {
    // as the backend lays them out (sk-core layout/treemap.rs)
    const gap = Math.max(1, Math.round(tokens.treemap.geometry.gap * f.info.dpr));
    return { w: f.info.width, h: f.info.height, gapX: gap, gapY: gap, polar: null };
  },
  // an open folder is a box with a header; its children cover its area
  filled: (f, row) => f.kind[row] !== Kind.FOLDER,
  touches: touchedRects,
};
