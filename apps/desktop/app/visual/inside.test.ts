// Blocks that something is in (inside.ts): as much of each as its share, in every picture; what is
// said about it and where; what is left out of many.

import { describe, expect, it } from "vitest";

import { flameGeometry } from "./flame/geometry";
import { polarGeometry } from "./flamePolar/geometry";
import { Kind } from "./frame";
import { cornerOf, type InsideSet, insideSet, said, shorten, type Within, withinOf } from "./inside";
import { overlap } from "./marks";
import { encodeFrame, type FixtureRow, PathRecorder, polarScene, rectScene } from "./testing/fixtures";
import { treemapGeometry } from "./treemap/geometry";
import type { RectFrame, VisualFrame, VisualGeometry } from "./types";

const recorder = () => new PathRecorder() as unknown as Path2D;
const ops = (p: Path2D) => (p as unknown as PathRecorder).ops;
const measure = (s: string) => [...s].length * 6;
const tint = (r: number) => ({ over: `o${r}`, both: "b", band: `s${r}` });
const make = <F extends VisualFrame>(g: VisualGeometry<F>, f: F, items: Within[], skip: number[] = [], dpr = 1): InsideSet | null => insideSet(g, f, items, new Set(skip), dpr, tint, measure, recorder);
const one = (node: number, part: number | null = 0.3, label = ""): Within => ({ node, part, label });
const blocks = (rows: Partial<FixtureRow>[]): RectFrame =>
  encodeFrame<RectFrame>("drawlist.v1", rows.map((r, i): FixtureRow => ({ key: i + 1, node: i + 1, parent: -1, kind: Kind.COLLAPSED, depth: 1, size: 100n, geo: [0, 0, 1, 1], ...r })), { width: 1000, height: 600 }).frame;

describe("what is in a block", () => {
  it("is taken as the backend has it, with a number alone for the block only", () => {
    expect(withinOf([7, { node: 8, part: 0.25, label: "a.txt · 3 MB" }, { node: 9, part: 7 }, { node: 10, part: Number.NaN, label: null }])).toEqual([one(7, null), one(8, 0.25, "a.txt · 3 MB"), one(9, 1), one(10, null)]);
    expect(withinOf(undefined)).toEqual([]);
    // the same block twice: both parts of it
    expect(withinOf([{ node: 1, part: 0.2, label: "a" }, { node: 1, part: 0.3, label: "b" }])).toEqual([one(1, 0.5, "a")]);
  });

  it("is said as plain text", () => {
    const name = "a\nb\u202Egnp.exe\u200B\u2069<b>";
    expect(withinOf([{ node: 1, part: 0.1, label: name }])[0]!.label).toBe("a bgnp.exe<b>");
    expect([...withinOf([{ node: 1, part: 0.1, label: "🎵".repeat(500) }])[0]!.label]).toHaveLength(200);
    expect(said("x", "Downloads")).toBe("\u2068Downloads\u2069 里面：\u2068x\u2069");
  });

  it("is left out of many when it is next to nothing", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ node: i + 1, part: i % 2 ? 0.01 : 0.4 }));
    expect(withinOf(many)).toHaveLength(20);
    expect(withinOf(many.slice(0, 6))).toHaveLength(6); // of a few, each is looked for
  });
});

describe("a name too long for its place", () => {
  it("keeps its ending and what is after the dot", () => {
    const label = "backup-of-the-whole-year-2026.tar.gz · 9.7 GB";
    const s = shorten(label, 150, measure)!;
    expect(measure(s)).toBeLessThanOrEqual(150);
    expect(s).toMatch(/^backup.*….*gz · 9\.7 GB$/);
    expect(shorten("a.txt · 1 MB", 150, measure)).toBe("a.txt · 1 MB");
    expect(shorten(label, 70, measure)).toBeNull(); // nothing of it would be left
  });
});

describe("the marks of blocks that something is in", () => {
  it("cover as much of a block as it is, in the treemap up from the bottom", () => {
    const f = blocks([{ geo: [10, 20, 200, 100] }, { geo: [300, 20, 400, 40] }, { geo: [10, 200, 100, 100] }]);
    const s = make(treemapGeometry, f, [one(1, 0.3), one(2, 0.25), one(3, 0.0001)])!;
    expect(ops(s.strips).map((o) => o.args)).toEqual([[10, 90, 200, 30], [300, 20, 100, 40], [10, 293, 100, 7]]); // a flat one from the left; so little is still seen
    expect(s.many).toBe(false);
    // the part isn't known: only the outline
    expect(ops(make(treemapGeometry, f, [one(1, null)])!.strips)).toEqual([]);
  });

  it("go along the bar and round the ring", () => {
    const flame = rectScene({ layout: "flame.v1" }).frame;
    const polar = polarScene().frame;
    const bar = flame.w.indexOf(Math.max(...flame.w));
    const [x, , w] = ops(make(flameGeometry, flame, [one(flame.key[bar]!, 0.5)])!.strips)[0]!.args as number[];
    expect([x, w]).toEqual([flame.x[bar], flame.w[bar]! / 2]);
    const wide = polar.a1.reduce((best, a, i) => (a - polar.a0[i]! > polar.a1[best]! - polar.a0[best]! ? i : best), 0);
    const cut = (part: number) => (ops(make(polarGeometry, polar, [one(polar.key[wide]!, part)])!.strips).find((o) => o.op === "arc")!.args as number[]).slice(3, 5);
    const [half, all] = [cut(0.5), cut(1)];
    expect(half[0]).toBeCloseTo(all[0]!);
    expect((half[1]! - half[0]!) / (all[1]! - all[0]!)).toBeCloseTo(0.5, 1);
  });

  it("are on the small items of an open folder, not on the files that are drawn", () => {
    const rows: Partial<FixtureRow>[] = [
      { kind: Kind.FOLDER, geo: [0, 0, 400, 300], size: 1000n },
      { kind: Kind.FILE, parent: 0, geo: [4, 20, 300, 276], size: 800n },
      { kind: Kind.SMALL, parent: 0, node: 1, geo: [308, 20, 88, 276], size: 200n },
    ];
    // a tenth of the folder is half of them
    expect(ops(make(treemapGeometry, blocks(rows), [one(1, 0.1)])!.strips).map((o) => o.args)).toEqual([[308, 158, 88, 138]]);
    const s = make(treemapGeometry, blocks(rows), [one(1, 0.9)])!;
    expect(ops(s.strips)[0]!.args).toEqual([308, 20, 88, 276]);
    // the folder first, then what lies in it
    expect(s.tints.map((t) => t.color)).toEqual(["o0", "o1", "o2"]);
  });

  it("leave alone what is lit as it is, and what isn't drawn", () => {
    const f = blocks([{ geo: [10, 20, 200, 100] }, { geo: [300, 20, 400, 40] }]);
    expect(make(treemapGeometry, f, [one(1), one(77)], [0])).toBeNull();
    const s = make(treemapGeometry, f, [one(1), one(2)], [0])!;
    expect(s.tints.map((t) => t.color)).toEqual(["o1"]);
  });

  it("say what it is in the block, not over its name nor over a thin strip", () => {
    const f = blocks([{ geo: [10, 20, 300, 200], name: "ml-lab", label: 3 }, { geo: [400, 20, 60, 60], name: "tiny", label: 3 }]);
    const s = make(treemapGeometry, f, [one(1, 0.02, "events.jsonl · 9.7 GB"), one(2, 0.5, "cache.bin · 1 GB")])!;
    expect(s.chips.map((c) => c.text)).toEqual(["events.jsonl · 9.7 GB"]);
    const c = s.chips[0]!;
    expect(c.x >= 10 && c.y >= 20 && c.x + c.w <= 310 && c.y + c.h <= 213).toBe(true);
    expect(overlap(c, { x: 10, y: 20, w: 74, h: 34 })).toBe(false);
    expect(s.left).toEqual([{ at: "tiny", what: "cache.bin · 1 GB" }]);
    expect(s.boxes).toHaveLength(2);
  });

  it("keep the words inside a sector", () => {
    const { frame: f } = polarScene({ width: 1200, height: 1000, detail: 1 });
    const rows = Array.from({ length: f.count }, (_, i) => i).filter((i) => f.parent[i] === -1).slice(0, 6);
    const s = make(polarGeometry, f, rows.map((r) => one(f.key[r]!, 0.4, "a.bin · 1 GB")))!;
    expect(s.chips.length).toBeGreaterThan(0);
    expect(s.chips.length + s.left.length).toBe(rows.length);
    for (const c of s.chips) {
      const at = [[c.x, c.y], [c.x + c.w, c.y], [c.x, c.y + c.h], [c.x + c.w, c.y + c.h]].map(([x, y]) => polarGeometry.hitTest(f, x!, y!));
      expect(new Set(at).size).toBe(1);
      expect(rows).toContain(at[0]);
    }
  });

  it("are shares alone when there are many: no words, no slivers", () => {
    const f = blocks(Array.from({ length: 60 }, (_, i) => ({ geo: [(i % 10) * 100, Math.floor(i / 10) * 100, i === 5 ? 3 : 90, 90] as const, name: `d${i}` })));
    const s = make(treemapGeometry, f, Array.from({ length: 60 }, (_, i) => one(i + 1, 0.2, i < 3 ? "x · 1 GB" : "")))!;
    expect([s.many, s.chips.length, s.boxes.length]).toEqual([true, 0, 0]);
    expect(ops(s.strips)).toHaveLength(59);
  });

  it("are quick with thousands", () => {
    const f = blocks(Array.from({ length: 6000 }, (_, i) => ({ geo: [(i % 100) * 10, Math.floor(i / 100) * 10, 9, 9] as const })));
    const t = performance.now();
    make(treemapGeometry, f, Array.from({ length: 6000 }, (_, i) => one(i + 1, 0.2)));
    expect(performance.now() - t).toBeLessThan(400);
  });
});

describe("the line in the corner", () => {
  it("goes to the right, or up, rather than over what it is about", () => {
    const [W, H, w, h] = [1000, 600, 300, 80];
    expect(cornerOf([], W, H, w, h)).toEqual({ right: false, up: 0 });
    expect(cornerOf([{ x: 0, y: 500, w: 200, h: 100 }], W, H, w, h)).toEqual({ right: true, up: 0 });
    // a row of bars along the bottom, one on another
    expect(cornerOf([{ x: 0, y: 560, w: 1000, h: 40 }, { x: 50, y: 500, w: 100, h: 60 }], W, H, w, h)).toEqual({ right: true, up: 40 });
    expect(cornerOf([{ x: 0, y: 0, w: 1000, h: 600 }], W, H, w, h)).toEqual({ right: false, up: 0 });
  });
});
