// What is lit, as cells: which of them run into one piece, and which stretches of their sides are the
// outline of that piece. Exact, on the pixels of the layout: blocks of one folder lie one gap apart,
// so a cell widened by half a gap meets its neighbours and never reaches a block that isn't lit.
// A cell is a rectangle in the picture (px) or, in the polar flame graph, a stretch of the turn
// (x, in the frame's units) and of the radius (y, px). Pure: marks are made of it in lit.ts.

/** x0, y0, x1, y1 */
export type Cell = readonly [number, number, number, number];

export interface Space {
  /** of the picture, px */
  w: number;
  h: number;
  /** between neighbours, px (sectors of a ring meet: 0) */
  gapX: number;
  gapY: number;
  polar: { cx: number; cy: number; unit: number } | null;
}

/** An end of a stretch: the outline goes on straight, turns away from the piece, or into it. */
export const End = { STRAIGHT: 0, CORNER: 1, BEND: 2 } as const;
/** top, right, bottom, left (polar: inner, clockwise end, outer, start) */
export type Side = 0 | 1 | 2 | 3;
export interface Stretch {
  /** which cell */
  cell: number;
  side: Side;
  /** from – to along the side */
  from: number;
  to: number;
  lo: number;
  hi: number;
  /** where the outline goes straight on: how far the next cell's stretch lies over this one's end */
  overLo: number;
  overHi: number;
  /** the cell and those of its piece around it: what the line may lie on round a bend */
  around: Cell[];
}

export interface Pieces {
  /** the cells, widened to the middle of the gaps around them and kept inside the picture */
  wide: Cell[];
  /** the piece each belongs to: 0 … count - 1 */
  of: Int32Array;
  count: number;
  /** all outlines */
  edges: Stretch[];
}

const TINY = 0.25;

/** Cells near each other, with where they are seen from there (the turn starts again). */
interface Near {
  i: number;
  dx: number;
}

/** Cells that touch or overlap, found in a grid. */
function neighbours(space: Space, wide: readonly Cell[]): Near[][] {
  const { polar } = space;
  const [bx, by] = polar ? [polar.unit / 128, 64] : [64, 64];
  const grid = new Map<number, number[]>();
  const near: Near[][] = wide.map(() => []);
  const seen = new Int32Array(wide.length).fill(-1);
  const each = (c: Cell, f: (key: number) => void) => {
    for (let y = Math.floor((c[1] - 1) / by); y <= Math.floor((c[3] + 1) / by); y++) for (let x = Math.floor((c[0] - 1) / bx); x <= Math.floor((c[2] + 1) / bx); x++) f((y + 8) * 65536 + x + 8);
  };
  wide.forEach((c, i) => {
    each(c, (key) => {
      const at = grid.get(key);
      if (!at) return void grid.set(key, [i]);
      for (const j of at) {
        const o = wide[j]!;
        if (seen[j] === i || o[0] > c[2] || o[2] < c[0] || o[1] > c[3] || o[3] < c[1]) continue;
        seen[j] = i;
        near[i]!.push({ i: j, dx: 0 });
        near[j]!.push({ i, dx: 0 });
      }
      at.push(i);
    });
  });
  if (polar) {
    // over the start of the turn; a whole ring meets itself
    const [first, last] = [[] as number[], [] as number[]];
    wide.forEach((c, i) => (c[0] <= 0 && first.push(i), c[2] >= polar.unit && last.push(i)));
    for (const i of last)
      for (const j of first)
        if (wide[i]![1] <= wide[j]![3] && wide[j]![1] <= wide[i]![3]) {
          near[i]!.push({ i: j, dx: polar.unit });
          near[j]!.push({ i, dx: -polar.unit });
        }
  }
  return near;
}

/** The pieces of cells that lie beside one another, with only the gap between them, and their
 *  outlines. Meeting at a corner is not beside. `group`: the one each cell belongs to; those of others
 *  beside it are pieces of their own. */
export function piecesOf(space: Space, cells: readonly Cell[], group?: readonly number[]): Pieces {
  const { polar, w, h } = space;
  const [ox, oy] = [Math.ceil(space.gapX / 2), polar ? space.gapY : Math.ceil(space.gapY / 2)];
  // In a ring the soft edges of two lit neighbours have to overlap, or a thread of what is behind is
  // left: a bit less than the half gap that each sector leaves free, on a turn that is split so finely
  // that neighbours don't always quite meet.
  const over = (c: Cell) => (polar && c[2] - c[0] < polar.unit ? (0.9 / Math.max(1, c[3]) / (2 * Math.PI)) * polar.unit : 0);
  const wide = cells.map((c): Cell => (polar ? [c[0] - over(c), Math.max(0, c[1] - oy), c[2] + over(c), c[3] + oy] : [Math.max(0, c[0] - ox), Math.max(0, c[1] - oy), Math.min(w, c[2] + ox), Math.min(h, c[3] + oy)]));
  const beside = neighbours(space, wide);
  const near = group ? beside.map((l, i) => l.filter((n) => group[n.i] === group[i])) : beside;

  const up = Int32Array.from(cells, (_, i) => i);
  const top = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]!]!;
    return i;
  };
  cells.forEach((a, i) => {
    for (const { i: j, dx } of near[i]!) {
      if (j === i) continue;
      const b = cells[j]!;
      const x = Math.max(a[0], b[0] + dx) - Math.min(a[2], b[2] + dx) - over(a) - over(b); // < 0: they overlap that much
      const y = Math.max(a[1], b[1]) - Math.min(a[3], b[3]);
      if ((x <= space.gapX && y < 0) || (y <= space.gapY && x < 0)) up[top(i)] = top(j);
    }
  });
  const no = new Map<number, number>();
  const of = Int32Array.from(cells, (_, i) => {
    const t = top(i);
    if (!no.has(t)) no.set(t, no.size);
    return no.get(t)!;
  });

  const edges: Stretch[] = [];
  cells.forEach((_, i) => {
    const c = wide[i]!;
    const others: Cell[] = [];
    for (const { i: j, dx } of near[i]!) if (of[j] === of[i]) others.push(dx ? [wide[j]![0] + dx, wide[j]![1], wide[j]![2] + dx, wide[j]![3]] : wide[j]!);
    const around = [c, ...others];
    const at = (x: number, y: number) => around.some((o) => x > o[0] && x < o[2] && y > o[1] && y < o[3]);
    for (let side = 0 as Side; side < 4; side++) {
      const flat = side % 2 === 0; // along x
      const line = side === 0 ? c[1] : side === 1 ? c[2] : side === 2 ? c[3] : c[0];
      const out = side === 1 || side === 2 ? TINY : -TINY;
      // the inner side of a disc is a point
      if (polar && side === 0 && line <= 0) continue;
      const [a, b] = flat ? [0, 2] : [1, 3]; // along the side
      const [p, q] = flat ? [1, 3] : [0, 2]; // across it
      const hidden = others.filter((o) => o[p]! < line + out && line + out < o[q]! && o[a]! < c[b]! && o[b]! > c[a]!).sort((m, n) => m[a]! - n[a]!);
      const point = (along: number, across: number) => (flat ? at(along, across) : at(across, along));
      // (along an arc a stretch of a pixel would only be a dot)
      const least = polar && flat ? (1.5 / Math.max(1, line) / (2 * Math.PI)) * polar.unit : TINY;
      const put = (from: number, to: number) => {
        if (to - from < least) return;
        const end = (e: number, step: number) => (!point(e + step, line - out) ? End.CORNER : point(e + step, line + out) ? End.BEND : End.STRAIGHT);
        const [lo, hi] = [end(from, -TINY), end(to, TINY)];
        // the one it goes on in
        const next = (e: number, step: number) => others.find((o) => (flat ? e + step > o[0] && e + step < o[2] && line - out > o[1] && line - out < o[3] : e + step > o[1] && e + step < o[3] && line - out > o[0] && line - out < o[2]));
        const overLo = lo === End.STRAIGHT ? Math.max(0, (next(from, -TINY)?.[b] ?? from) - from) : 0;
        const overHi = hi === End.STRAIGHT ? Math.max(0, to - (next(to, TINY)?.[a] ?? to)) : 0;
        edges.push({ cell: i, side, from, to, lo, hi, overLo, overHi, around });
      };
      let from = c[a]!;
      for (const o of hidden) {
        if (o[a]! > from) put(from, o[a]!);
        from = Math.max(from, o[b]!);
      }
      if (from < c[b]!) put(from, c[b]!);
    }
  });
  return { wide, of, count: no.size, edges };
}
