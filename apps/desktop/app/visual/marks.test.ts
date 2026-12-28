// What a plugin points out (marks.ts): what is lit in each picture, what runs into one piece, the
// numbers, where the note goes, and how the marks come and go.

import { describe, expect, it } from "vitest";

import { flameGeometry } from "./flame/geometry";
import { polarGeometry, polarOf } from "./flamePolar/geometry";
import { Kind } from "./frame";
import { Fade, groups, HINT_FADE_MS, HINT_HOLD_MS, MARK_FADE_MS, type MarkPick, markSet, type NoteRoom, placeNote, Rim, rounded, within } from "./marks";
import { encodeFrame, type FixtureRow, PathRecorder, polarScene, rectScene } from "./testing/fixtures";
import { treemapGeometry } from "./treemap/geometry";
import { type Box, HIT_NONE, HIT_ROOT, type RectFrame, type VisualFrame, type VisualGeometry } from "./types";

const recorder = () => new PathRecorder() as unknown as Path2D;
const ops = (p: Path2D | null) => (p as unknown as PathRecorder | null)?.ops ?? [];
const tint = () => ({ over: "a", both: "b" });
const set = <F extends VisualFrame>(g: VisualGeometry<F>, f: F, rows: number[], light = false, dpr = 1, of: (r: number) => { over: string; both: string } = tint) => markSet(g, f, { rows, light } satisfies MarkPick, dpr, of, recorder);

/** Files of a treemap at these places (all in the zoom root unless `parent` says otherwise). */
const blocks = (...at: ([number, number, number, number] | { geo: [number, number, number, number]; parent?: number; kind?: number; key?: number })[]): RectFrame =>
  encodeFrame<RectFrame>(
    "drawlist.v1",
    at.map((b, i): FixtureRow => {
      const r = Array.isArray(b) ? { geo: b } : b;
      return { key: i + 1, node: i + 1, parent: -1, kind: Kind.FILE, depth: 1, size: 1n, ...r };
    }),
    { width: 1000, height: 600 },
  ).frame;

describe("outlines", () => {
  it("rounds rectangles, and only them", () => {
    const p = new PathRecorder();
    rounded(p, 5).rect(10, 20, 100, 6); // no more than half of the short side
    expect(p.ops.filter((o) => o.op === "arc").map((o) => o.args[2])).toEqual([3, 3, 3, 3]);
    const at = p.points();
    expect([Math.min(...at.map((q) => q.x)), Math.max(...at.map((q) => q.y))]).toEqual([10, 26]);
    const square = new PathRecorder();
    rounded(square, 0).rect(0, 0, 4, 4);
    expect(square.ops.map((o) => o.op)).toEqual(["rect"]);
  });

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

describe("what hangs together", () => {
  const rim = (x: number, y: number, w: number, h: number) => {
    const r = new Rim(4);
    r.rect(x, y, w, h);
    return r.lines;
  };
  it("is what only a seam lies between", () => {
    // 2 px apart, 2 px below, 6 px apart (another folder), far away; and by way of a third
    const of = groups([rim(0, 0, 50, 50), rim(52, 10, 50, 7), rim(0, 52, 9, 9), rim(108, 0, 20, 20), rim(300, 300, 20, 20)], 4);
    expect(of[1]).toBe(of[0]);
    expect(of[2]).toBe(of[0]);
    expect(new Set(of).size).toBe(3);
  });
  it("copes with thousands", () => {
    const many = Array.from({ length: 3000 }, (_, i) => rim((i % 60) * 18, Math.floor(i / 60) * 18, 16, 16));
    expect(new Set(groups(many, 4)).size).toBe(1);
  });
});

describe("light marks", () => {
  it("run into one piece with one outline, seams included", () => {
    const f = blocks([0, 0, 50, 50], [52, 0, 50, 50], [0, 52, 102, 30], [400, 300, 80, 80]);
    const s = set(treemapGeometry, f, [0, 1, 2, 3], true);
    expect([s.pieces, s.outlined, s.marks.length]).toEqual([2, 2, 0]);
    expect(2 * s.pad).toBeGreaterThan(2); // neighbours overlap once widened
    // towards a lit neighbour the corners are square: four round ones would leave a hole; one that
    // stands alone keeps its own
    expect(ops(s.area).filter((o) => o.op === "rect")).toHaveLength(3);
    expect(ops(s.area).filter((o) => o.op === "arc")).toHaveLength(4);
    expect(s.edge).toBe(s.area);
  });

  it("leave crumbs without an outline: only the colour", () => {
    // one large piece of two, and small ones all over
    const crumbs = Array.from({ length: 200 }, (_, i): [number, number, number, number] => [300 + (i % 20) * 30, Math.floor(i / 20) * 50, 14, 14]);
    const s = set(treemapGeometry, blocks([0, 0, 140, 140], [142, 0, 100, 140], ...crumbs), Array.from({ length: 202 }, (_, i) => i), true);
    expect([s.pieces, s.outlined]).toEqual([201, 1]);
    expect(ops(s.edge)).toHaveLength(2);
    expect(ops(s.area).filter((o) => o.op === "closePath" || o.op === "rect")).toHaveLength(202);
    // small ones that hang together are a piece like any other
    const wall = Array.from({ length: 40 }, (_, i): [number, number, number, number] => [(i % 8) * 16, Math.floor(i / 8) * 16, 14, 14]);
    expect(set(treemapGeometry, blocks(...wall), wall.map((_, i) => i), true)).toMatchObject({ pieces: 1, outlined: 1 });
    // many of about the same size: none
    const even = Array.from({ length: 60 }, (_, i): [number, number, number, number] => [(i % 10) * 90, Math.floor(i / 10) * 90, 60, 60]);
    expect(set(treemapGeometry, blocks(...even), even.map((_, i) => i), true)).toMatchObject({ pieces: 60, outlined: 0, edge: null });
  });

  it("take each block's own colour, in few paths", () => {
    const f = blocks({ geo: [0, 0, 300, 300], kind: Kind.FOLDER }, { geo: [2, 20, 100, 100], parent: 0 }, { geo: [104, 20, 100, 100], parent: 0 }, [400, 0, 50, 50]);
    const s = set(treemapGeometry, f, [0, 3], true, 1, (r) => ({ over: r === 0 ? "folder" : "file", both: `sum ${r}` }));
    expect(s.rows).toEqual([0, 1, 2, 3]); // what lies in a folder is lit with it
    expect(s.tints.map((t) => t.color)).toEqual(["folder", "file"]); // the folder first: its files lie over it
    expect(ops(s.tints[1]!.path).filter((o) => o.op === "closePath")).toHaveLength(3);
    expect(s.bands).toEqual([]); // no colour for them
    // seams only between what was picked, not between a folder's files
    expect(s.seams.map((t) => t.color)).toEqual(["sum 0", "sum 3"]);
  });
});

describe("the bands of the light marks", () => {
  const banded = (r: number) => ({ over: "a", both: "b", band: r === 0 ? "folder" : "file" });
  it("lie on a folder and on all that is in it, in the pictures' order", () => {
    const f = blocks({ geo: [0, 0, 300, 300], kind: Kind.FOLDER }, { geo: [2, 20, 100, 100], parent: 0 }, [400, 0, 50, 50]);
    const s = set(treemapGeometry, f, [0, 2], true, 1, banded);
    expect(s.bands.map((b) => [b.color, b.unit])).toEqual([["folder", true], ["file", false], ["file", true]]);
    expect(set(treemapGeometry, f, [0, 2], false, 1, () => ({ over: "a", both: "b" })).bands).toEqual([]);
  });
  it("are left out on crumbs, which only get the colour", () => {
    const crumbs = Array.from({ length: 30 }, (_, i): [number, number, number, number] => [300 + i * 20, 300, 10, 10]);
    const s = set(treemapGeometry, blocks([0, 0, 200, 200], ...crumbs), Array.from({ length: 31 }, (_, i) => i), true, 1, banded);
    expect(s.bands.map((b) => b.color)).toEqual(["folder"]); // (the first block's colour: only it)
    expect(s.tints.length).toBeGreaterThan(0);
    // many of a fair size have them, though no outline each
    const even = Array.from({ length: 60 }, (_, i): [number, number, number, number] => [(i % 10) * 90, Math.floor(i / 10) * 90, 60, 60]);
    expect(set(treemapGeometry, blocks(...even), even.map((_, i) => i), true, 1, banded)).toMatchObject({ edge: null, bands: [{ color: "folder" }, { color: "file" }] });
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
    // it is in no outline then, only in what is lit
    const s = set(treemapGeometry, f, [0]);
    expect(ops(s.edge)).toHaveLength(0);
    expect(ops(s.area).length).toBeGreaterThan(0);
  });

  it("draw no rings that run into each other", () => {
    const s = set(treemapGeometry, blocks([500, 300, 6, 6], [508, 300, 6, 6], [800, 100, 6, 6]), [0, 1, 2]);
    expect(s.marks.map((m) => !!m.ring)).toEqual([false, false, true]);
  });

  it("give one within another a line of its own", () => {
    const f = blocks({ geo: [0, 0, 300, 300], kind: Kind.FOLDER }, { geo: [2, 20, 100, 100], parent: 0 });
    const s = set(treemapGeometry, f, [0, 1]);
    expect(ops(s.inner)).not.toHaveLength(0);
    expect(s.marks).toHaveLength(2);
    expect(set(treemapGeometry, f, [0]).inner).toBeNull();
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
