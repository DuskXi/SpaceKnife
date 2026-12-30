// What a plugin points out (marks.ts): what is lit in each picture, what runs into one piece, the
// numbers, where the note goes, and how the marks come and go.

import { describe, expect, it } from "vitest";

import { flameGeometry } from "./flame/geometry";
import { polarGeometry, polarOf } from "./flamePolar/geometry";
import { Kind } from "./frame";
import { Shape, STRIDE, type Tier, type Tint } from "./lit";
import { carryRows, Fade, HINT_FADE_MS, HINT_HOLD_MS, MARK_FADE_MS, type MarkPick, type MarkSet, markSet, type NoteRoom, placeNote, Rim, within } from "./marks";
import { encodeFrame, type FixtureRow, polarScene, rectScene } from "./testing/fixtures";
import { treemapGeometry } from "./treemap/geometry";
import { type Box, HIT_NONE, HIT_ROOT, type RectFrame, type VisualFrame, type VisualGeometry } from "./types";

const ACCENT = 0.9;
const INK = 0.8;
/** Colours that tell the row they are on. */
const tint = (r: number): Tint => ({ both: [(r + 2) / 1024, 0, 0, 1], rest: [0, (r + 2) / 1024, 0, 1], band: null });
const set = <F extends VisualFrame>(g: VisualGeometry<F>, f: F, rows: number[], light = false, dpr = 1, of = tint, was: Tier | null = null) =>
  markSet(g, f, { rows, light } satisfies MarkPick, dpr, { accent: [ACCENT, ACCENT, ACCENT, 1], ink: [INK, INK, INK, 1], tintOf: of, measure: (x) => x.length * 6 }, was);
/** The shapes of a set, read back. */
const decoded = ({ shapes: s }: MarkSet) =>
  Array.from({ length: s.count }, (_, i) => {
    const v = [...s.data.subarray(i * STRIDE, (i + 1) * STRIDE)];
    const color = Math.abs(v[4]! - ACCENT) < 1e-3 ? "accent" : Math.abs(v[4]! - INK) < 1e-3 ? "ink" : `row ${Math.round(v[4]! * 1024) - 2}`;
    return { cell: v.slice(0, 4), color, alpha: v[7]!, banded: v[11] === 1, shape: v[12]! };
  });

/** Files of a treemap at these places (all in the zoom root unless `parent` says otherwise). */
const blocks = (...at: ([number, number, number, number] | { geo: [number, number, number, number]; parent?: number; kind?: number; key?: number; size?: bigint })[]): RectFrame =>
  encodeFrame<RectFrame>(
    "drawlist.v1",
    at.map((b, i): FixtureRow => {
      const r = Array.isArray(b) ? { geo: b } : b;
      return { key: i + 1, node: i + 1, parent: -1, kind: Kind.FILE, depth: 1, size: 1n, ...r };
    }),
    { width: 1000, height: 600 },
  ).frame;

describe("outlines", () => {
  it("walks along lines and arcs, and knows what is inside", () => {
    const r = new Rim(10);
    r.rect(0, 0, 100, 40);
    const line = r.lines[0]!;
    for (let i = 1; i < line.length; i++) expect(Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y)).toBeLessThanOrEqual(10.01);
    expect(within(r.lines, { x: 50, y: 20 })).toBe(true);
    expect(within(r.lines, { x: 50, y: 41 })).toBe(false);
    // the hole of a whole ring isn't in it
    const p = polarScene();
    const g = polarOf(p.frame)!;
    const ring = new Rim(6);
    ring.moveTo(300, 200);
    ring.arc(200, 200, 100, 0, 2 * Math.PI);
    ring.closePath();
    ring.moveTo(260, 200);
    ring.arc(200, 200, 60, 2 * Math.PI, 0, true);
    ring.closePath();
    expect([within(ring.lines, { x: 200, y: 200 }), within(ring.lines, { x: 280, y: 200 })]).toEqual([false, true]);
    expect(g.gap).toBe(2);
  });
});

describe("light marks", () => {
  it("run into one piece, with one line of the same strength around each", () => {
    const f = blocks([0, 0, 50, 50], [52, 0, 50, 50], [0, 52, 102, 30], [400, 300, 80, 80]);
    const s = set(treemapGeometry, f, [0, 1, 2, 3], true);
    expect([s.pieces, s.tier, s.marks.length]).toEqual([2, 0, 0]);
    expect(s.box).toEqual({ x: 0, y: 0, w: 480 + 13 + 1 + 3, h: 380 + 13 + 1 + 3 }); // with the glow and the gap
  });

  it("are weaker together when they are many, never some of them only", () => {
    const at = (n: number, size: number) => blocks(...Array.from({ length: n }, (_, i): [number, number, number, number] => [(i % 30) * 33, Math.floor(i / 30) * 33, size, size]));
    const all = (n: number, size = 28, was: 0 | 1 | 2 | null = null) => set(treemapGeometry, at(n, size), Array.from({ length: n }, (_, i) => i), true, 1, tint, was);
    expect([5, 24, 60, 240].map((n) => all(n).tier)).toEqual([0, 0, 1, 2]);
    expect(all(60, 8).tier).toBe(1); // small ones sooner
    expect(all(60, 4).tier).toBe(2);
    expect(all(3, 3).tier).toBe(0); // a few are to be found however small
    // a few more or less of the next row change nothing
    expect([all(28, 28, 0).tier, all(28, 28, 1).tier, all(20, 28, 1).tier, all(16, 28, 1).tier]).toEqual([0, 1, 1, 0]);
    // each block its line, or all of it is one
    const s = all(240);
    const lines = decoded(s).filter((x) => x.color === "accent" && x.shape === Shape.FILL);
    expect(new Set(lines.map((x) => Math.min(x.cell[2] - x.cell[0], x.cell[3] - x.cell[1])))).toEqual(new Set([1]));
    expect(lines).toHaveLength(4 * 240);
  });

  it("are the folder itself, its header too, once all that is in it is lit", () => {
    const f = blocks({ geo: [0, 0, 300, 122], kind: Kind.FOLDER, size: 100n }, { geo: [3, 20, 100, 99], parent: 0, size: 60n }, { geo: [105, 20, 192, 99], parent: 0, size: 40n }, [400, 0, 50, 50]);
    const s = set(treemapGeometry, f, [1, 2], true);
    expect([s.rows, s.pieces]).toEqual([[0, 1, 2], 1]);
    expect(decoded(s).find((x) => x.color === "row 0")!.cell).toEqual([0, 0, 301, 123]); // to the middle of the gap around it, inside the picture
    expect([...s.how]).toEqual([1, 1, 1, 0]);
    // side by side in it they meet in the middle of the gap, and leave the header alone
    expect(decoded(s).filter((x) => /row [12]/.test(x.color)).map((x) => x.cell)).toEqual([[2, 19, 104, 120], [104, 19, 298, 120]]);
    expect(decoded(set(treemapGeometry, f, [0])).find((x) => x.color === "row 1")!.cell).toEqual([3, 20, 103, 119]);
    expect(set(treemapGeometry, f, [1], true).rows).toEqual([1]);
    expect(set(treemapGeometry, f, [1, 3], true).boxes).toEqual([{ x: 3, y: 20, w: 100, h: 99 }, { x: 400, y: 0, w: 50, h: 50 }]);
    // there is more in it than the picture shows
    const half = blocks({ geo: [0, 0, 300, 122], kind: Kind.FOLDER, size: 400n }, { geo: [3, 20, 294, 99], parent: 0, size: 100n });
    expect(set(treemapGeometry, half, [1], true).rows).toEqual([1]);
  });

  it("take each block's own colour, with bands on all but crumbs", () => {
    const f = blocks({ geo: [0, 0, 300, 300], kind: Kind.FOLDER }, { geo: [2, 20, 100, 100], parent: 0 }, [400, 0, 20, 20]);
    const banded = (r: number): Tint => ({ ...tint(r), band: [0, 0, 1, 1] });
    const s = set(treemapGeometry, f, [0, 2], true, 1, banded);
    const own = decoded(s).filter((x) => x.color.startsWith("row"));
    expect(own.map((x) => [x.color, x.banded])).toEqual([["row 0", true], ["row 2", false], ["row 1", true]]); // what lies in a folder over it
    expect(decoded(set(treemapGeometry, f, [0], false)).some((x) => x.banded)).toBe(false);
  });
});

describe("somewhere in the folder that fills the treemap", () => {
  it("is dashes around the picture, without a veil, and its words", () => {
    const f = blocks([0, 0, 500, 600], [502, 0, 498, 600]);
    const withRoot = { ...f, info: { ...f.info, root: { key: 99 }, breadcrumb: [{ key: 99, label: "Downloads" }] } } as RectFrame;
    const pick = { rows: [], light: true, inside: [{ node: 99, part: 0.1, label: "a.txt · 3 MB" }] };
    const s = markSet(treemapGeometry, withRoot, pick, 1, { accent: [ACCENT, ACCENT, ACCENT, 1], ink: [INK, INK, INK, 1], tintOf: tint, measure: () => 6 });
    expect([s.veiled, s.box, s.left]).toEqual([false, { x: 0, y: 0, w: 1000, h: 600 }, [{ at: "Downloads", what: "a.txt · 3 MB" }]]);
    expect(decoded(s).every((d) => d.color === "accent" || d.color === "ink")).toBe(true); // nothing is covered
    expect(decoded(s).some((d) => d.color === "accent")).toBe(true);
  });
});

describe("marks of the picture before", () => {
  it("are carried to the rows that lie where they were", () => {
    const f = blocks([0, 0, 100, 100], [102, 0, 100, 100], [204, 0, 100, 100]);
    // other rows, one a bit wider, one new
    const g = blocks([204, 0, 100, 100], [102, 0, 101, 100], [400, 0, 50, 50], [0, 0, 100, 100]);
    expect([...carryRows(treemapGeometry, f, Uint8Array.of(1, 2, 0), g)]).toEqual([0, 2, 0, 1]);
    const p = polarScene().frame;
    const how = p.key.map((k) => k % 3);
    expect([...carryRows(polarGeometry, p, Uint8Array.from(how), p)]).toEqual([...how]);
  });
});

describe("full marks", () => {
  it("light a folder with all that is in it, in every picture", () => {
    for (const [g, f] of [[flameGeometry, rectScene({ layout: "flame.v1" }).frame], [polarGeometry, polarScene().frame]] as [VisualGeometry, VisualFrame][]) {
      const sub = f.rowOf(3);
      const s = set(g, f, [sub]);
      const inside = [...f.key.keys()].filter((r) => {
        let p = r;
        while (p >= 0 && p !== sub) p = f.parent[p]!;
        return p === sub;
      });
      expect(s.rows).toEqual(inside);
      expect(s.pieces).toBe(1); // bars above one another, sectors around one another
      expect(s.marks).toHaveLength(1);
      expect(s.marks[0]!.badge).toBeNull(); // the only one has no number
      const own = g.bounds(f, sub)!;
      const all = s.marks[0]!.box;
      expect(all.w * all.h).toBeGreaterThan(own.w * own.h);
    }
  });

  it("light the zoom root's bar or disc, not all of the picture", () => {
    for (const [g, f] of [[flameGeometry, rectScene({ layout: "flame.v1" }).frame], [polarGeometry, polarScene().frame]] as [VisualGeometry, VisualFrame][]) {
      const s = set(g, f, [HIT_ROOT]);
      expect(s.rows).toEqual([HIT_ROOT]);
      expect(s.marks[0]!.box).toEqual(g.bounds(f, HIT_ROOT));
    }
    // the treemap has none: nothing to light
    expect(set(treemapGeometry, rectScene().frame, [HIT_ROOT]).rows).toEqual([]);
  });

  it("are numbered in the plugin's order, at the top left corner", () => {
    const f = blocks([100, 100, 200, 100], [500, 300, 200, 100], [100, 400, 200, 100]);
    const s = set(treemapGeometry, f, [2, 0, 1]);
    expect(s.marks.map((m) => [m.no, m.hit])).toEqual([[1, 2], [2, 0], [3, 1]]);
    for (const m of s.marks) {
      const b = m.badge!;
      expect(b.stem).toBeNull();
      expect(Math.hypot(b.x - m.box.x, b.y - m.box.y)).toBeLessThan(5);
    }
    // what isn't drawn here keeps its number for itself; the same one twice is one
    expect(set(treemapGeometry, f, [HIT_NONE, 0]).marks.map((m) => [m.no, !!m.badge])).toEqual([[2, true]]);
    expect(set(treemapGeometry, f, [0, 0]).marks.map((m) => [m.no, !!m.badge])).toEqual([[1, false]]);
  });

  it("keep the numbers inside the picture and apart", () => {
    const f = blocks([0, 0, 90, 60], [92, 0, 90, 60], [910, 0, 90, 60], [0, 540, 90, 60], [910, 540, 90, 60]);
    const s = set(treemapGeometry, f, [0, 1, 2, 3, 4]);
    const boxes = s.marks.map(({ badge: b }): Box => ({ x: b!.x - b!.w / 2, y: b!.y - b!.h / 2, w: b!.w, h: b!.h }));
    for (const b of boxes) expect(b.x >= 0 && b.y >= 0 && b.x + b.w <= 1000 && b.y + b.h <= 600).toBe(true);
    for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
  });

  it("put a ring around a small block, and its number beside it on a line", () => {
    const f = blocks([500, 300, 6, 7], [100, 100, 200, 100], [700, 100, 5, 60]);
    const [small, , thin] = set(treemapGeometry, f, [0, 1, 2]).marks;
    expect(small!.ring).toMatchObject({ x: 503, y: 303.5 });
    expect(small!.ring!.r).toBeGreaterThanOrEqual(13);
    const [from, to] = small!.badge!.stem!;
    expect(Math.hypot(from.x - 503, from.y - 303.5)).toBeCloseTo(small!.ring!.r);
    expect(Math.hypot(to.x - from.x, to.y - from.y)).toBeCloseTo(9);
    // a thin bar keeps its outline: a ring around it would be around its neighbours as well
    expect(thin!.ring).toBeNull();
    expect(thin!.badge!.stem).not.toBeNull();
  });

  it("draw no rings that run into each other", () => {
    const s = set(treemapGeometry, blocks([500, 300, 6, 6], [508, 300, 6, 6], [800, 100, 6, 6]), [0, 1, 2]);
    expect(s.marks.map((m) => !!m.ring)).toEqual([false, false, true]);
  });

  it("give one within another a line of its own", () => {
    const f = blocks({ geo: [0, 0, 300, 300], kind: Kind.FOLDER }, { geo: [2, 20, 100, 100], parent: 0 });
    const s = set(treemapGeometry, f, [0, 1]);
    const lines = (x: MarkSet) => decoded(x).filter((d) => d.color === "accent" && d.shape === Shape.FILL).length;
    expect(s.marks).toHaveLength(2);
    expect([lines(set(treemapGeometry, f, [0])), lines(s)]).toEqual([4, 8]);
  });

  it("scale with the pixels of the screen", () => {
    const f = blocks([200, 200, 12, 14]);
    expect(set(treemapGeometry, f, [0], false, 1).marks[0]!.ring).toBeNull(); // 12 × 14 px: an outline will do
    expect(set(treemapGeometry, f, [0], false, 2).marks[0]!.ring!.r).toBeGreaterThanOrEqual(26); // 6 × 7
  });
});

describe("the note", () => {
  const mark = (x: number, y: number, w: number, h: number): NoteRoom["marks"][number] => {
    const rim = new Rim(8);
    rim.rect(x, y, w, h);
    return { box: { x, y, w, h }, rim: rim.lines, ring: null };
  };
  const room = (marks: NoteRoom["marks"], more: Partial<NoteRoom> = {}): NoteRoom => ({ w: 1000, h: 600, note: { w: 240, h: 90 }, marks, keep: [], panel: null, ...more });
  const hits = (p: { x: number; y: number }, b: Box) => p.x < b.x + b.w && b.x < p.x + 240 && p.y < b.y + b.h && b.y < p.y + 90;

  it("stands beside the block with a short line, on none of the marks, inside the picture", () => {
    for (const [x, y] of [[0, 0], [800, 0], [0, 500], [800, 500], [400, 250], [380, 0], [380, 500]] as const) {
      const m = mark(x, y, 200, 100);
      const p = placeNote(room([m]))!;
      expect(hits(p, m.box)).toBe(false);
      expect(p.x >= 10 && p.y >= 10 && p.x + 240 <= 990 && p.y + 90 <= 590).toBe(true);
      const [from, to] = p.line!;
      expect(Math.hypot(to.x - from.x, to.y - from.y)).toBeLessThan(30);
      expect(from.x >= p.x && from.x <= p.x + 240 && from.y >= p.y && from.y <= p.y + 90).toBe(true);
    }
  });

  it("keeps off all the marks, the numbers and the filter's floater, and draws no line for several", () => {
    const marks = [mark(100, 100, 100, 100), mark(230, 100, 200, 200), mark(100, 230, 100, 200)];
    const floater = { x: 440, y: 90, w: 300, h: 60 };
    const p = placeNote(room(marks, { keep: [floater] }))!;
    for (const b of [...marks.map((m) => m.box), floater]) expect(hits(p, b)).toBe(false);
    expect(p.line).toBeNull();
  });

  it("goes nowhere when there is no room, or none near enough", () => {
    expect(placeNote(room([mark(0, 0, 1000, 600)]))).toBeNull();
    expect(placeNote(room([mark(20, 20, 960, 560)]))).toBeNull();
    expect(placeNote(room([mark(0, 0, 50, 50)], { w: 250 }))).toBeNull();
    expect(placeNote(room([]))).toBeNull();
    // only the far corner is free
    const wall = mark(0, 0, 50, 50);
    expect(placeNote(room([wall], { keep: [{ x: 60, y: 0, w: 640, h: 600 }, { x: 0, y: 60, w: 700, h: 540 }] }))).toBeNull();
  });

  it("stays where it is while that will do", () => {
    const first = placeNote(room([mark(400, 250, 200, 100)]))!;
    const moved = placeNote(room([mark(390, 246, 204, 100)], { last: first }))!;
    expect([moved.x, moved.y]).toEqual([first.x, first.y]);
    // in the same room it stays though it would stand better elsewhere, and only then
    const far = mark(first.x - 100 - 200 - 40, 250, 200, 100);
    const stays = placeNote(room([far], { last: first, stay: true }))!;
    expect([stays.x, stays.y]).toEqual([first.x, first.y]);
    expect(placeNote(room([mark(first.x + 10, first.y + 10, 200, 100)], { last: first, stay: true }))).not.toMatchObject({ x: first.x, y: first.y });
    const gone = placeNote(room([mark(first.x, first.y, 200, 100)], { last: first }))!;
    expect(hits(gone, { x: first.x, y: first.y, w: 200, h: 100 })).toBe(false);
  });

  it("rather stands away from the plugin's panel, and where nothing is drawn", () => {
    const m = mark(520, 250, 200, 100);
    expect(placeNote(room([m]))!.x).toBeGreaterThan(720);
    expect(placeNote(room([m], { panel: "right" }))!.x + 240).toBeLessThan(520);
    expect(placeNote(room([mark(300, 250, 200, 100)], { panel: "left" }))!.x).toBeGreaterThan(500);
    const low = mark(400, 330, 560, 120);
    expect(placeNote(room([low], { panel: "bottom" }))!.y).toBeLessThan(600 - 90 - 40);
    const free = placeNote(room([m], { drawn: (p) => p.y > 240 }))!;
    expect(free.y + 90).toBeLessThanOrEqual(250);
  });

  it("measures from a sector itself, not from its box", () => {
    // a quarter of a ring: its box holds the middle of the picture, it doesn't
    const rim = new Rim(8);
    rim.arc(500, 300, 280, 0, Math.PI / 2);
    rim.arc(500, 300, 240, Math.PI / 2, 0, true);
    rim.closePath();
    const p = placeNote(room([{ box: { x: 500, y: 300, w: 280, h: 280 }, rim: rim.lines, ring: null }]))!;
    const [from, to] = p.line!;
    expect(Math.hypot(to.x - from.x, to.y - from.y)).toBeLessThan(40);
    expect(rim.lines[0]!.some((q) => q.x > p.x && q.x < p.x + 240 && q.y > p.y && q.y < p.y + 90)).toBe(false);
  });

  it("points at the ring around a small block", () => {
    const p = placeNote(room([{ ...mark(500, 300, 6, 6), ring: { x: 503, y: 303, r: 13 } }]))!;
    expect(Math.hypot(p.line![1].x - 503, p.line![1].y - 303)).toBeCloseTo(13, 0);
  });
});

describe("coming and going", () => {
  it("fades from where it is, and at once under reduced motion", () => {
    const f = new Fade();
    f.go(1, 1000, MARK_FADE_MS);
    expect([f.at(1000), f.at(1090), f.at(1180), f.moving(1090), f.moving(1180)]).toEqual([0, 0.5, 1, true, false]);
    f.go(0, 1090, MARK_FADE_MS);
    expect(f.at(1135)).toBeCloseTo(0.25);
    expect(f.at(1180)).toBeCloseTo(0);
    const still = new Fade();
    still.go(1, 1000, 0);
    expect([still.at(1000), still.moving(1000)]).toEqual([1, false]);
    f.cut();
    expect([f.at(5000), f.on]).toEqual([0, false]);
  });

  it("waits between two rows before the light marks go", () => {
    const f = new Fade();
    f.go(1, 0, HINT_FADE_MS);
    f.go(0, 100, HINT_FADE_MS, HINT_HOLD_MS);
    expect([f.at(100 + HINT_HOLD_MS - 1), f.moving(120)]).toEqual([1, true]);
    f.go(1, 150, HINT_FADE_MS); // the next row
    expect([f.at(150), f.at(1000)]).toEqual([1, 1]);
    f.go(0, 1000, HINT_FADE_MS, HINT_HOLD_MS);
    expect(f.at(1000 + HINT_HOLD_MS + HINT_FADE_MS)).toBe(0);
  });
});
