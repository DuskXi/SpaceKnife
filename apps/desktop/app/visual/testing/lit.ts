// Made-up pictures for lit.test.ts: small ones, laid out by the backend's rules (sk-core layout/),
// blocks as whole pixels.

import type { Cell } from "../cells";
import { flameGeometry } from "../flame/geometry";
import { polarGeometry } from "../flamePolar/geometry";
import { Kind } from "../frame";
import type { MarkSet } from "../marks";
import { treemapGeometry } from "../treemap/geometry";
import type { Hit, PolarFrame, RectFrame, VisualFrame, VisualGeometry } from "../types";
import { encodeFrame, type FixtureRow } from "./fixtures";

export interface LitSource {
  geometry: VisualGeometry;
  frame: VisualFrame;
  /** of the picture, or of the turn (units) and the radius */
  W: number;
  H: number;
  rows: Hit[];
  /** whole pixels */
  cells: Cell[];
  kind: number[];
  parent: number[];
  polar: boolean;
  /** rows that must not be touched: those that aren't lit and hold nothing that is (a folder's own
   * ground lies in the gaps) */
  unlit(s: MarkSet): Hit[];
}

interface Row {
  parent: number;
  kind: number;
  cell: Cell;
}

export function litSource(visual: "treemap" | "flame" | "polar", rand: () => number, dpr: number): LitSource {
  const gap = Math.max(1, Math.round(2 * dpr));
  const rows: Row[] = [];
  let [W, H] = [Math.round(200 * dpr), Math.round(130 * dpr)];
  if (visual === "treemap") {
    const [header, pad] = [Math.round(18 * dpr), Math.round(3 * dpr)];
    const split = (x0: number, y0: number, x1: number, y1: number, parent: number, depth: number, cuts: number): void => {
      const [w, h] = [x1 - x0, y1 - y0];
      if (cuts > 0 && Math.max(w, h) > 8 * dpr && rand() < 0.9) {
        const k = 0.2 + rand() * 0.6;
        if (w > h) {
          const x = Math.round(x0 + w * k);
          return split(x0, y0, x, y1, parent, depth, cuts - 1), split(x, y0, x1, y1, parent, depth, cuts - 1);
        }
        const y = Math.round(y0 + h * k);
        return split(x0, y0, x1, y, parent, depth, cuts - 1), split(x0, y, x1, y1, parent, depth, cuts - 1);
      }
      if (w <= gap || h <= gap) return;
      const cell: Cell = [x0, y0, x1 - gap, y1 - gap];
      const open = depth < 3 && w > 40 * dpr && h > 40 * dpr && rand() < 0.7;
      const i = rows.push({ parent, kind: open ? Kind.FOLDER : rand() < 0.3 ? Kind.COLLAPSED : Kind.FILE, cell }) - 1;
      if (open) split(cell[0] + pad, cell[1] + header, cell[2] - pad + gap, cell[3] - pad + gap, i, depth + 1, 3);
    };
    split(0, 0, W + gap, H + gap, -1, 0, 3);
  } else {
    // bars on bars, or rings around rings
    if (visual === "polar") [W, H] = [720, Math.round(20 * dpr) + 5 * Math.round(24 * dpr)];
    const step = visual === "polar" ? Math.round(24 * dpr) : Math.floor(H / 5);
    const side = visual === "polar" ? 0 : gap; // sectors meet
    const level = (x0: number, x1: number, parent: number, depth: number): void => {
      let x = x0;
      while (x < x1) {
        const to = Math.min(x1, x + Math.max(side + 1, Math.round((0.1 + rand() * 0.6) * (x1 - x0))));
        const y = visual === "polar" ? Math.round(20 * dpr) + depth * step + Math.ceil(gap / 2) : H - (depth + 1) * step;
        if (to - side <= x) break;
        const cell: Cell = [x, y, to - side, y + step - gap];
        const open = depth < 4 && to - x > 12 && rand() < 0.75;
        const i = rows.push({ parent, kind: open ? Kind.FOLDER : Kind.FILE, cell }) - 1;
        if (open) level(x, rand() < 0.5 ? to : x + Math.round((to - x) * 0.8), i, depth + 1);
        x = to;
      }
    };
    level(0, visual === "polar" ? W : W + gap, -1, 0);
  }
  const fixture = rows.map((r, i): FixtureRow => {
    const [x0, y0, x1, y1] = r.cell;
    return { key: i + 1, node: i + 1, parent: r.parent, kind: r.kind, depth: 1, size: BigInt((x1 - x0) * (y1 - y0)), geo: visual === "polar" ? [x0, x1, y0, y1] : [x0, y0, x1 - x0, y1 - y0] };
  });
  const layout = visual === "treemap" ? "drawlist.v1" : visual === "flame" ? "flame.v1" : "polar.v1";
  const geometry =
    visual === "treemap"
      ? null
      : visual === "flame"
        ? ({ kind: "flame", origin: "bottom", row_h: 26, rows: 5, gap, root: { x: 0, y: 0, w: 1, h: 1 } } as const)
        : ({ kind: "polar", cx: 0, cy: 0, radius: H, hole: 0, ring_w: 24, rings: 5, gap, unit: W } as const);
  const { frame } = encodeFrame<RectFrame | PolarFrame>(layout, fixture, { width: W, height: H, dpr, geometry });
  return {
    geometry: { treemap: treemapGeometry, flame: flameGeometry, polar: polarGeometry }[visual] as VisualGeometry,
    frame,
    W,
    H: H + gap,
    rows: rows.map((_, i) => i),
    cells: rows.map((r) => r.cell),
    kind: rows.map((r) => r.kind),
    parent: rows.map((r) => r.parent),
    polar: visual === "polar",
    unlit: (s) => rows.flatMap((r, i) => (s.how[i] || (visual === "treemap" && r.kind === Kind.FOLDER) ? [] : [i])),
  };
}
