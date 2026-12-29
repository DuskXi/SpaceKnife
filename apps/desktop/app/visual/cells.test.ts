// Outlines checked pixel by pixel: hundreds of made-up treemaps and flame graphs, laid out as the
// backend does it, some blocks of them lit. The line of a piece is what an eraser as wide as the line
// takes off its rim: worked out here on the pixels, the slow way.

import { describe, expect, it } from "vitest";

import { type Cell, End, type Pieces, piecesOf, type Space } from "./cells";
import { strips } from "./lit";
import { random } from "./testing/fixtures";

const W = 220;
const H = 150;
const space = (gap: number, w = W, h = H): Space => ({ w, h, gapX: gap, gapY: gap, polar: null });

/** Blocks as the treemap lays them out: cells of a rectangle one gap larger, each short of one gap. */
function layout(rand: () => number, gap: number, x0: number, y0: number, x1: number, y1: number, out: Cell[], depth = 0): void {
  const [w, h] = [x1 - x0, y1 - y0];
  if (depth > 5 || w < 9 || h < 9 || (depth > 1 && rand() < 0.22)) {
    if (w > gap && h > gap) out.push([x0, y0, x1 - gap, y1 - gap]);
    return;
  }
  const at = 0.2 + rand() * 0.6;
  if (w > h * (0.6 + rand())) {
    const x = Math.round(x0 + w * at);
    layout(rand, gap, x0, y0, x, y1, out, depth + 1);
    layout(rand, gap, x, y0, x1, y1, out, depth + 1);
  } else {
    const y = Math.round(y0 + h * at);
    layout(rand, gap, x0, y0, x1, y, out, depth + 1);
    layout(rand, gap, x0, y, x1, y1, out, depth + 1);
  }
}

const grid = (fill = 0) => new Uint8Array(W * H).fill(fill);
const paint = (g: Uint8Array, c: Cell, v = 1) => {
  for (let y = Math.max(0, c[1]); y < Math.min(H, c[3]); y++) for (let x = Math.max(0, c[0]); x < Math.min(W, c[2]); x++) g[y * W + x] = v;
};
/** What of `area` is nearer than `w` to what isn't of it (or to the edge of the picture). */
function rim(area: Uint8Array, w: number): Uint8Array {
  const out = grid();
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (!area[y * W + x]) continue;
      search: for (let dy = -w; dy <= w; dy++)
        for (let dx = -w; dx <= w; dx++) {
          const [X, Y] = [x + dx, y + dy];
          if (X < 0 || Y < 0 || X >= W || Y >= H || !area[Y * W + X]) {
            out[y * W + x] = 1;
            break search;
          }
        }
    }
  return out;
}
/** The pieces of a picture, by its pixels: what hangs together by its sides. */
function islands(area: Uint8Array): number {
  const seen = grid();
  let n = 0;
  for (let s = 0; s < area.length; s++) {
    if (!area[s] || seen[s]) continue;
    n++;
    const todo = [s];
    seen[s] = 1;
    while (todo.length) {
      const i = todo.pop()!;
      const [x, y] = [i % W, Math.floor(i / W)];
      for (const [X, Y] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]] as const) {
        const j = Y * W + X;
        if (X >= 0 && Y >= 0 && X < W && Y < H && area[j] && !seen[j]) (seen[j] = 1), todo.push(j);
      }
    }
  }
  return n;
}
const drawn = (s: Space, p: Pieces, w: number) => {
  const g = grid();
  for (const c of strips(s, p, w)) paint(g, c.cell);
  return g;
};
const same = (a: Uint8Array, b: Uint8Array) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `${i % W}, ${Math.floor(i / W)}: ${a[i]} instead of ${b[i]}`;
  return "";
};

describe("pieces, pixel by pixel", () => {
  it("have one whole outline each, and nothing of a block that isn't lit is covered", () => {
    let [merged, single] = [0, 0];
    for (let n = 0; n < 400; n++) {
      const rand = random(n + 1);
      const dpr = [1, 1.25, 1.5, 1.75, 2][n % 5]!;
      const gap = Math.max(1, Math.round(2 * dpr));
      const all: Cell[] = [];
      layout(rand, gap, 0, 0, W + gap, H + gap, all);
      const share = [0.1, 0.3, 0.6, 0.95][n % 4]!;
      const lit = all.filter(() => rand() < share);
      if (!lit.length) continue;
      const s = space(gap);
      const p = piecesOf(s, lit);
      const dark = grid();
      for (const c of all) if (!lit.includes(c)) paint(dark, c);
      for (const w of [1, 2, 3]) {
        // blocks no wider than the line are all line: they need no more than that
        const line = drawn(s, p, w);
        const want = grid();
        for (let k = 0; k < p.count; k++) {
          const area = grid();
          p.wide.forEach((c, i) => p.of[i] === k && paint(area, c));
          rim(area, w).forEach((v, i) => v && (want[i] = 1));
        }
        const thin = lit.some((c) => Math.min(c[2] - c[0], c[3] - c[1]) < w);
        if (!thin) expect(same(line, want), `layout ${n}, gap ${gap}, line ${w}`).toBe("");
        for (let i = 0; i < line.length; i++) if (line[i] && (dark[i] || !want[i])) expect.fail(`layout ${n}, line ${w}: outside at ${i % W}, ${Math.floor(i / W)}`);
        // every lit block's sides: beside a lit one of its piece, or the line
        for (const [i, c] of p.wide.entries()) {
          const mine = (x: number, y: number) => p.wide.some((o, j) => p.of[j] === p.of[i] && x >= o[0] && x < o[2] && y >= o[1] && y < o[3]);
          for (let x = c[0]; x < c[2]; x++) for (const [y, out] of [[c[1], c[1] - 1], [c[3] - 1, c[3]]] as const) if (!mine(x, out) && !line[y * W + x]) expect.fail(`layout ${n}: no line at ${x}, ${y}`);
          for (let y = c[1]; y < c[3]; y++) for (const [x, out] of [[c[0], c[0] - 1], [c[2] - 1, c[2]]] as const) if (!mine(out, y) && !line[y * W + x]) expect.fail(`layout ${n}: no line at ${x}, ${y}`);
        }
      }
      for (const c of p.wide) for (let y = c[1]; y < c[3]; y++) for (let x = c[0]; x < c[2]; x++) if (dark[y * W + x]) expect.fail(`layout ${n}: the colour covers ${x}, ${y}`);
      // as many pieces as hang together when only the gaps between neighbours are closed
      const area = grid();
      for (const c of lit) paint(area, c);
      for (const a of lit)
        for (const b of lit) {
          const [x, y] = [Math.max(a[0], b[0]), Math.max(a[1], b[1])];
          const [X, Y] = [Math.min(a[2], b[2]), Math.min(a[3], b[3])];
          if (y < Y && x - X === gap) paint(area, [X, y, x, Y]);
          if (x < X && y - Y === gap) paint(area, [x, Y, X, y]);
        }
      expect(p.count, `layout ${n}`).toBe(islands(area));
      p.count < lit.length ? merged++ : single++;
    }
    expect([merged > 100, single > 20]).toEqual([true, true]);
  }, 60_000);

  it("turn their corners: no gap at a bend, nothing beyond a corner", () => {
    // an L of two blocks, the second taller
    const p = piecesOf(space(2), [[10, 40, 40, 60], [42, 10, 60, 60]]);
    expect(p.count).toBe(1);
    const top = p.edges.find((e) => e.cell === 0 && e.side === 0)!;
    expect([top.lo, top.hi, top.from]).toEqual([End.CORNER, End.BEND, 9]);
    const left = p.edges.find((e) => e.cell === 1 && e.side === 3)!;
    expect([left.lo, left.hi, left.to]).toEqual([End.CORNER, End.BEND, 39]);
    // flush: the line goes on
    const row = piecesOf(space(2), [[10, 40, 40, 60], [42, 40, 60, 60]]);
    expect(row.edges.filter((e) => e.side === 0).map((e) => [e.lo, e.hi])).toEqual([[End.CORNER, End.STRAIGHT], [End.STRAIGHT, End.CORNER]]);
    expect(row.edges).toHaveLength(6);
  });

  it("don't reach over a header, another block, or a corner", () => {
    expect(piecesOf(space(2), [[10, 10, 40, 40], [10, 60, 40, 80]]).count).toBe(2); // a header between
    expect(piecesOf(space(2), [[10, 10, 40, 40], [42, 42, 60, 60]]).count).toBe(2);
    expect(piecesOf(space(2), [[10, 10, 40, 40], [45, 10, 60, 40]]).count).toBe(2); // two folders' edges between
    // what belongs to others stays apart, with a line of its own between
    const three: [number, number, number, number][] = [[10, 40, 40, 60], [42, 40, 60, 60], [62, 40, 80, 60]];
    expect([...piecesOf(space(2), three, [0, 0, 1]).of]).toEqual([0, 0, 1]);
    expect(piecesOf(space(2), three, [0, 0, 1]).edges.filter((e) => e.side % 2).map((e) => [e.cell, e.side])).toEqual([[0, 3], [1, 1], [2, 1], [2, 3]]);
  });

  it("go round the ring, over the start of the turn too", () => {
    const s: Space = { w: 400, h: 400, gapX: 0, gapY: 2, polar: { cx: 200, cy: 200, unit: 1000 } };
    const p = piecesOf(s, [[0, 50, 200, 90], [800, 50, 1000, 90], [400, 50, 500, 90], [0, 92, 100, 130]]);
    expect(p.count).toBe(2);
    expect(p.of[0]).toBe(p.of[1]);
    expect(p.of[0]).toBe(p.of[3]);
    expect(p.edges.filter((e) => e.cell === 0 && e.side === 3)).toEqual([]);
    // the ring outside covers part of the arc
    const arc = p.edges.find((e) => e.cell === 0 && e.side === 2)!;
    expect([Math.round(arc.from), Math.round(arc.to), arc.lo, arc.hi]).toEqual([101, 202, End.BEND, End.CORNER]); // a bit over its sides
    // neighbours that don't quite meet are one piece all the same, without a thread between them
    const close = piecesOf(s, [[400, 50, 500, 90], [500.5, 50, 600, 90]]);
    expect([close.count, close.edges.length]).toEqual([1, 6]);
    // a whole ring has no ends
    expect(piecesOf(s, [[0, 50, 1000, 90]]).edges.map((e) => e.side)).toEqual([0, 2]);
    expect(piecesOf(s, [[0, 0, 1000, 60]]).edges.map((e) => e.side)).toEqual([2]);
  });

  it("copes with thousands", () => {
    const cells = Array.from({ length: 6000 }, (_, i): Cell => [(i % 100) * 12, Math.floor(i / 100) * 12, (i % 100) * 12 + 10, Math.floor(i / 100) * 12 + 10]);
    const t = performance.now();
    expect(piecesOf(space(2, 1300, 800), cells.filter((_, i) => i % 3)).count).toBeGreaterThan(0);
    expect(performance.now() - t).toBeLessThan(250);
  });
});
