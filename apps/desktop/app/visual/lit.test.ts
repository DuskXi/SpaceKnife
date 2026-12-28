// All that is drawn for a highlight, put on pixels: made-up treemaps with folders in folders, flame
// graphs and rings, a part of them lit or partly meant, at every scale and in every strength. No block
// that isn't lit is touched, and each that is has a line on every side that isn't its neighbour's.

import { describe, expect, it } from "vitest";

import type { RGBA } from "@/treemap/paint";

import { Kind } from "./frame";
import { type LitSource, litSource } from "./testing/lit";
import { Shape, type Shapes, STRIDE, tierOf, type Tier, type Tint, weightOf } from "./lit";
import { type MarkSet, markSet } from "./marks";
import { random } from "./testing/fixtures";

const A = 0.9;
const tint = (r: number): Tint => ({ both: [(r + 2) / 4096, 0, 0, 1], rest: [0, (r + 2) / 4096, 0, 1], band: null });
const ink = { accent: [A, A, A, 1] as RGBA, ink: [0.8, 0.8, 0.8, 1] as RGBA, tintOf: tint, measure: (s: string) => s.length * 6 };

const LINE = 1;
const HAIR = 2;
const COLOR = 3;
const GLOW = 4;
/** What of the highlight is on top of each pixel (a rounded corner is all line; in a ring the
 *  picture is the turn unrolled, a pixel a unit). */
function pixels(s: Shapes, W: number, H: number, unit: number): Uint8Array {
  const out = new Uint8Array(W * H);
  for (let i = 0; i < s.count; i++) {
    const [x0, y0, x1, y1] = s.data.subarray(i * STRIDE) as unknown as [number, number, number, number];
    const [r, , , a, , , , mode, shape, w, dir] = s.data.subarray(i * STRIDE + 4) as unknown as [number, number, number, number, number, number, number, number, number, number, number];
    const v = shape === Shape.GLOW || shape === Shape.GLOW_CORNER || shape === Shape.GLOW_RADIAL ? GLOW : Math.abs(r - A) < 1e-3 ? LINE : Math.abs(r - 0.8) < 1e-3 ? HAIR : COLOR;
    if (v === GLOW || a < 0.99 || mode === 2) continue; // the glow and dashes are checked apart
    let [l, t, e, b] = [x0, y0, x1, y1];
    if (shape === Shape.RADIAL) {
      // `w` px along the ring's middle, as units of the turn
      const n = Math.max(1, Math.round(((w / ((y0 + y1) / 2)) * unit) / (2 * Math.PI)));
      if (dir > 0) e = Math.min(x1, x0 + n);
      else l = Math.max(x0, x1 - n);
    }
    [l, t, e, b] = [Math.round(l), Math.round(t), Math.round(e), Math.round(b)];
    for (let y = Math.max(0, t); y < Math.min(H, b); y++) for (let x = Math.max(0, l); x < Math.min(W, e); x++) out[y * W + x] = v;
  }
  return out;
}

const check = (s: MarkSet, src: LitSource, what: string): void => {
  const { W, H, cells, unlit, polar } = src;
  const px = pixels(s.shapes, W, H, polar ? W : 0);
  for (const r of unlit(s)) {
    let [x0, y0, x1, y1] = cells[r]!;
    // a sector is painted half a gap short of its sides
    const seam = polar ? Math.ceil(((s.space.gapY / 2) * W) / (2 * Math.PI * y0)) : 0;
    [x0, x1] = [x0 + seam, x1 - seam];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (px[y * W + x]) expect.fail(`${what}: row ${r} isn't lit, but covered at ${x}, ${y}`);
  }
  // sides of what is lit: the line is on it or in the gap, or what is beside it is lit as well
  const lit = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && px[y * W + x]! > 0;
  const reach = Math.ceil(s.space.gapY / 2) + weightOf(s.tier, s.light, s.dpr).line;
  for (const r of s.rows) {
    if (r < 0 || (!polar && src.parent[r]! >= 0 && s.how[src.parent[r]!] === 1)) continue; // within a lit folder
    const [x0, y0, x1, y1] = cells[r]!;
    const side = (x: number, y: number, dx: number, dy: number): boolean => {
      // outward from the block's own edge: over the gap to a lit neighbour, or a line on the way out or just inside
      const gap = dx ? s.space.gapX : s.space.gapY;
      let [n, met] = [0, false];
      for (; n <= gap && lit(x + dx * n, y + dy * n); n++) met ||= px[(y + dy * n) * W + x + dx * n] === LINE;
      if (n > gap && lit(x + dx * n, y + dy * n)) return true;
      for (let k = 0; k < reach && !met; k++) met ||= lit(x - dx * k, y - dy * k) && px[(y - dy * k) * W + x - dx * k] === LINE;
      return met;
    };
    const all = (from: number, to: number, ok: (at: number) => boolean, least: number, which: string) => {
      for (let [at, bare] = [from, 0]; at < to; at++) {
        bare = ok(at) ? 0 : bare + 1;
        if (bare > least) expect.fail(`${what}: no line ${which} row ${r} at ${at}, tier ${s.tier}`);
      }
    };
    // (along an arc a pixel or two that something doesn't cover get none)
    const few = polar ? Math.ceil((1.6 * W) / (2 * Math.PI * y0)) : 0;
    all(x0, x1, (x) => side(x, y0, 0, -1), few, "above");
    all(x0, x1, (x) => side(x, y1 - 1, 0, 1), few, "below");
    // (over the start of the turn a ring goes on)
    if (!polar || x0 > 0) all(y0, y1, (y) => side(x0, y, -1, 0), 0, "left of");
    if (!polar || x1 < W) all(y0, y1, (y) => side(x1 - 1, y, 1, 0), 0, "right of");
  }
};

describe("a highlight on pixels", () => {
  it.each(["treemap", "flame", "polar"] as const)("touches nothing that isn't lit, and leaves no lit block without its line (%s)", (visual) => {
    const seen = new Set<Tier>();
    for (let n = 0; n < 300; n++) {
      const rand = random(1000 + n);
      const dpr = [1, 1.25, 1.5, 1.75, 2][n % 5]!;
      const src = litSource(visual, rand, dpr);
      const share = [0.05, 0.2, 0.5, 0.9][n % 4]!;
      const rows = src.rows.filter((r) => src.kind[r] !== Kind.FOLDER || rand() < 0.2).filter(() => rand() < share);
      // some are only partly meant
      const inside = n % 3 ? [] : src.rows.filter((r) => src.kind[r] !== Kind.FOLDER && !rows.includes(r) && rand() < 0.2).map((r) => ({ node: src.frame.key[r]!, part: rand(), label: "" }));
      const s = markSet(src.geometry, src.frame, { rows, light: n % 7 !== 0, inside }, dpr, ink, n % 2 ? null : ((n % 3) as Tier));
      if (!s.rows.length) continue;
      seen.add(s.tier);
      check(s, src, `${visual} ${n} at ${dpr}`);
    }
    expect(seen.size).toBeGreaterThanOrEqual(2);
  }, 120_000);
});

describe("how strong it is", () => {
  it("goes by how many and how small, and holds on to what it was", () => {
    expect([1, 24, 25, 200, 201].map((n) => tierOf(n, 40, null))).toEqual([0, 0, 1, 1, 2]);
    expect([tierOf(30, 40, 0), tierOf(30, 40, 1), tierOf(19, 40, 1), tierOf(18, 40, 1)]).toEqual([0, 1, 1, 0]);
    expect([tierOf(240, 40, 1), tierOf(240, 40, 2), tierOf(150, 40, 2)]).toEqual([1, 2, 1]);
  });

  it("is a line of whole pixels at every scale, thinner with each step", () => {
    for (const dpr of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      const [a, b, c] = ([0, 1, 2] as const).map((t) => weightOf(t, true, dpr));
      expect([a!.line, b!.line, c!.line].every((x) => Number.isInteger(x) && x >= 1)).toBe(true);
      expect(a!.line + a!.hair).toBeGreaterThan(b!.line);
      expect(b!.line).toBeGreaterThanOrEqual(c!.line);
      expect([a!.glow > 0, b!.glow, c!.glow]).toEqual([true, 0, 0]);
    }
  });
});
