import { describe, expect, it } from "vitest";

import { flameGeometry } from "./flame/geometry";
import { polarGeometry } from "./flamePolar/geometry";
import { meant, TOUCH } from "./picking";
import { encodeFrame } from "./testing/fixtures";
import { treemapGeometry } from "./treemap/geometry";
import type { PolarFrame, RectFrame } from "./types";

const row = (key: number, parent: number, geo: [number, number, number, number], kind = 0) => ({ key, node: key, parent, kind, depth: 1, geo, size: 1n });

describe("what a frame over the picture means", () => {
  it("a folder all in it, and what is in one that only sticks into it", () => {
    // a folder with two files, one beside it
    const f = encodeFrame<RectFrame>("drawlist.v1", [row(1, -1, [0, 0, 100, 100], 1), row(2, 0, [2, 20, 40, 70]), row(3, 0, [50, 20, 40, 70]), row(4, -1, [110, 0, 50, 100])], { width: 200, height: 100 }).frame;
    const at = (x: number, y: number, w: number, h: number) => meant(f, treemapGeometry.touches(f, { x, y, w, h })).map((r) => f.key[r]);
    expect(at(0, 0, 100, 100)).toEqual([1]);
    expect(at(0, 0, 200, 100)).toEqual([1, 4]);
    expect(at(30, 30, 5, 5)).toEqual([2]);
    expect(at(30, 30, 90, 5)).toEqual([2, 3, 4]);
    expect(at(10, 5, 20, 5)).toEqual([1]); // only its header
    expect(at(101, 0, 5, 100)).toEqual([]);
  });

  it("a bar and those above it", () => {
    const f = encodeFrame<RectFrame>("flame.v1", [row(1, -1, [0, 60, 100, 20], 1), row(2, 0, [0, 38, 60, 20], 1), row(3, 1, [0, 16, 30, 20])], { width: 200, height: 100 }).frame;
    const at = (x: number, y: number, w: number, h: number) => meant(f, flameGeometry.touches(f, { x, y, w, h })).map((r) => f.key[r]);
    expect(at(0, 0, 200, 100)).toEqual([1]);
    expect(at(0, 10, 61, 50)).toEqual([2]);
    expect(at(10, 10, 5, 70)).toEqual([3]);
    expect(at(80, 65, 5, 5)).toEqual([1]);
  });

  it("sectors, as a count of points says it", () => {
    const unit = 3600;
    const geometry = { kind: "polar" as const, cx: 200, cy: 200, hole: 40, ring_w: 50, gap: 2, rings: 3, unit };
    const rows = [];
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let ring = 0; ring < 3; ring++) for (let a = rnd(200); a < unit; ) {
      const b = Math.min(unit, a + 60 + rnd(1500));
      rows.push(row(rows.length + 1, -1, [a, b, 40 + 50 * ring, 88 + 50 * ring]));
      a = b + rnd(100);
    }
    const f = encodeFrame<PolarFrame>("polar.v1", rows, { width: 400, height: 400, geometry } as never).frame;
    for (let n = 0; n < 60; n++) {
      const b = { x: rnd(360), y: rnd(360), w: 2 + rnd(140), h: 2 + rnd(140) };
      const got = polarGeometry.touches(f, b);
      const seen = new Uint8Array(f.count);
      for (let x = b.x + 0.25; x < b.x + b.w; x += 0.5) for (let y = b.y + 0.25; y < b.y + b.h; y += 0.5) {
        const r = Math.hypot(x - 200, y - 200);
        const u = ((Math.atan2(x - 200, 200 - y) / (2 * Math.PI) + 1) % 1) * unit;
        for (let i = 0; i < f.count; i++) if (r > f.r0[i]! + 0.5 && r < f.r1[i]! - 0.5 && u > f.a0[i]! + 3 && u < f.a1[i]! - 3) seen[i] = 1;
      }
      for (let i = 0; i < f.count; i++) if (seen[i]) expect(got[i], `row ${i} in ${JSON.stringify(b)}`).toBeGreaterThan(0);
      // and nothing that is far from it
      for (let i = 0; i < f.count; i++) {
        const o = polarGeometry.bounds(f, i)!;
        if (o.x > b.x + b.w || o.y > b.y + b.h || o.x + o.w < b.x || o.y + o.h < b.y) expect(got[i]).toBe(TOUCH.NONE);
      }
    }
  });
});
