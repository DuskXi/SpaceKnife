import { describe, expect, it } from "vitest";

import { familyOf, hexOfRgb, ShadeBook, tintOf } from "@/lib/classShades";
import { legendOf } from "@/lib/classLegend";
import { type LevelNo, NONE } from "@/lib/classTree";
import { testTree } from "@/lib/testing/classTree";
import { palette } from "@/lib/theme";
import { decodeFrame } from "@/protocol/rpc";
import { fillOf, rgba } from "@/treemap/paint";

import { decodeVisualFrame, Kind } from "./frame";
import { folderFill, ringFill } from "./colors";
import { foldedClass, shadeRows } from "./kinds";
import { encodeBinary, type FixtureRow, frameInfo, rowColumns } from "./testing/fixtures";

const tree = testTree();
const first = { 1: tree.node(1, 0), 2: tree.node(2, 0), 3: tree.node(3, 0) };
const no = (id: string, level: LevelNo) => tree.index(id, level) - first[level];
/** kind, size, group and its percent, detail and its percent, the percent of the class */
type Row = [number, number, string, number, string, number, number?];

function frameOf(rows: Row[]) {
  const list = rows.map(([kind, size], i): FixtureRow => ({ key: i + 1, node: i + 1, parent: -1, kind, depth: 1, geo: [0, 0, 10, 10], size: BigInt(size) }));
  const { columns, names } = rowColumns("drawlist.v1", list);
  const u8 = (f: (r: Row) => number) => Uint8Array.from(rows, f);
  Object.assign(columns, {
    top: u8((r) => no(r[2].split("/")[0]!, 1)),
    top_share: u8((r) => r[6] ?? r[3]),
    mid: u8((r) => no(r[2], 2)),
    mid_share: u8((r) => r[3]),
    detail: u8((r) => no(r[4], 3)),
    detail_share: u8((r) => r[5]),
    place: Uint16Array.from(rows, () => 0),
    place_part: u8(() => 0),
  });
  const info = frameInfo({ rows: rows.length, class_tree: tree.version });
  return decodeVisualFrame(decodeFrame(encodeBinary("drawlist.v1", columns, { names }, info.seq)), info)!;
}
const family = (top: number) => familyOf(tree.at(top)!.id, (palette().treemap.class as Record<string, string>)[tree.at(top)!.id]!, false);
const shadesOf = (rows: Row[], level: 2 | 3, only = NONE) => {
  const f = frameOf(rows);
  expect(f.kinds).not.toBe(null);
  return { f, s: shadeRows(f, f.kinds!, { tree, book: new ShadeBook(tree), level, only, family }) };
};
const grey = rgba("#23252D");

const ROWS: Row[] = [
  [Kind.FILE, 500, "code/source", 100, "code/rust", 100],
  [Kind.FILE, 400, "code/source", 100, "code/python", 100],
  [Kind.COLLAPSED, 300, "code/build", 95, "code/native", 60],
  [Kind.COLLAPSED, 300, "code/build", 70, "code/native", 60],
  [Kind.SMALL, 200, "video/film", 55, "video/mp4", 40],
  [Kind.FOLDER, 900, "code/source", 100, "code/rust", 100],
];

describe("shadeRows", () => {
  it("colours by group: files, small items by the half, a folded folder when nearly all of it is one", () => {
    const { s } = shadesOf(ROWS, 2);
    const name = (i: number) => tree.at(s.node(i))?.id ?? null;
    expect([0, 1, 2, 3, 4, 5].map(name)).toEqual(["code/source", "code/source", "code/build", null, "video/film", null]);
    expect(hexOfRgb(s.fill(0, grey)!)).toBe(family(tree.index("code", 1))[0]);
    expect(s.fill(3, grey)).toBe(null);
    expect(s.fill(5, grey)).toBe(null);
    // only a tint, over the grey it would have
    const tint = hexOfRgb(s.fill(2, grey)!);
    expect(tint).not.toBe(hexOfRgb(grey));
    expect(tint).not.toBe(s.hex(s.node(2)));
  });

  it("goes down to kinds, and back to the group where no one kind takes enough", () => {
    const { s } = shadesOf(ROWS, 3);
    const name = (i: number) => [tree.at(s.node(i))?.id, tree.at(s.node(i))?.level];
    expect(name(0)).toEqual(["code/rust", 3]);
    expect(name(1)).toEqual(["code/python", 3]);
    expect(name(2)).toEqual(["code/build", 2]);
    expect(name(4)).toEqual(["video/film", 2]);
    expect(hexOfRgb(s.fill(0, grey)!)).not.toBe(hexOfRgb(s.fill(1, grey)!));
  });

  const MIXED: Row[] = [
    [Kind.FILE, 500, "game/packs", 100, "game/packs", 100],
    [Kind.COLLAPSED, 300, "game/packs", 95, "game/packs", 95],
    [Kind.COLLAPSED, 400, "game/packs", 45, "game/packs", 45, 100],
    [Kind.COLLAPSED, 400, "game/packs", 45, "game/packs", 45, 79],
    [Kind.SMALL, 100, "video/film", 40, "video/mp4", 30, 60],
    [Kind.COLLAPSED, 200, "audio/sound", 60, "audio/sound", 60, 90],
  ];
  it("gives a folded folder of several kinds of one class that class's colour, as faint as any folded one's", () => {
    for (const level of [2, 3] as const) {
      const { s } = shadesOf(MIXED, level);
      expect([1, 2, 3, 4, 5].map((i) => tree.at(s.node(i))?.id ?? null)).toEqual(["game/packs", "game", null, "video", "audio"]);
      const game = family(tree.index("game", 1))[0]!;
      expect(hexOfRgb(s.fill(2, grey)!)).toBe(tintOf(hexOfRgb(grey), game));
      expect(s.fill(3, grey)).toBe(null); // mixed further: grey as ever
      // small items: the class's own colour, as without class levels
      expect(hexOfRgb(s.fill(4, grey)!)).toBe(family(tree.index("video", 1))[0]);
      expect([...s.mixed].map(([n, m]) => [tree.at(n)!.id, m.bytes, m.folded])).toEqual([["game", 400, true], ["video", 100, false], ["audio", 200, true]]);
    }
  });

  it("changes no other colour for it", () => {
    for (const level of [2, 3] as const) {
      const [a, b] = [shadesOf(MIXED, level).s, shadesOf(MIXED.map((r) => (r[6] === 100 ? [r[0], r[1], r[2], r[3], r[4], r[5], 50] : r)), level).s];
      for (const i of [0, 1, 3, 4, 5]) expect(a.fill(i, grey)).toEqual(b.fill(i, grey));
    }
    // with all twelve given away too: kinds enough for that, then a class nothing else is of
    const many = tree.nodes.filter((n) => n.level === 3 && !n.id.startsWith("game/")).map((n): Row => [Kind.FILE, 100, tree.nodes[n.parent]!.id, 100, n.id, 100]);
    const [with_, without] = [shadesOf([...many, [Kind.COLLAPSED, 5000, "game/packs", 45, "game/packs", 45, 100]], 3).s, shadesOf(many, 3).s];
    expect([...with_.own]).toEqual([...without.own]);
    many.forEach((_, i) => expect(with_.fill(i, grey)).toEqual(without.fill(i, grey)));
  });

  it("shows it with its class when that is looked at alone, and grey with any other", () => {
    const game = shadesOf(MIXED, 2, tree.index("game", 1)).s;
    expect(hexOfRgb(game.fill(2, grey)!)).toBe(tintOf(hexOfRgb(grey), family(tree.index("game", 1))[0]!));
    const audio = shadesOf(MIXED, 2, tree.index("audio", 1)).s;
    const saturated = (c: ArrayLike<number>) => Math.max(c[0]!, c[1]!, c[2]!) - Math.min(c[0]!, c[1]!, c[2]!);
    expect(saturated(audio.fill(2, grey)!)).toBeLessThan(saturated(game.fill(2, grey)!) / 2);
    expect(saturated(audio.fill(4, grey)!)).toBeLessThan(0.15);
  });

  it("has the class of a folded folder at 「粗」 too, in all three pictures", () => {
    const f = frameOf(MIXED);
    const ids = ["video", "image", "audio", "archive", "exec", "doc", "game", "code", "data", "other"];
    const at = tree.nodes.filter((n) => n.level === 1).map((n) => n.id);
    const game = (palette().treemap.class as Record<string, string>).game!;
    expect(at.every((id) => ids.includes(id))).toBe(true);
    expect([0, 1, 2, 3, 4, 5].map((i) => at[foldedClass(f, i)] ?? null)).toEqual([null, "game", "game", null, null, "audio"]);
    const collapsed = palette().treemap.collapsed;
    expect(hexOfRgb(fillOf(f, 2, "class", at))).toBe(tintOf(collapsed, game));
    expect(hexOfRgb(fillOf(f, 1, "class", at))).toBe(tintOf(collapsed, game));
    expect(hexOfRgb(fillOf(f, 3, "class", at))).toBe(collapsed);
    for (const mode of ["flat", "time"] as const) expect(hexOfRgb(fillOf(f, 2, mode, at))).toBe(collapsed);
    // the user's own colour of a class
    expect(hexOfRgb(fillOf(f, 2, "class", at, undefined, at.map(() => "#00FFFF")))).toBe(tintOf(collapsed, "#00FFFF"));
    const s = { colorMode: "class" as const, classIds: at, classColors: [] };
    expect(hexOfRgb(folderFill(f, 2, s))).toBe(tintOf(hexOfRgb(ringFill(1)), game));
    expect(folderFill(f, 3, s)).toEqual(ringFill(1));
    // with the finer levels on it is theirs to say
    f.shades = shadesOf(MIXED, 2).s;
    expect(fillOf(f, 3, "class", at)).toEqual(rgba(collapsed));
  });

  it("knows no row outside the frame", () => {
    const { s } = shadesOf(ROWS, 2);
    expect(s.fill(99, grey)).toBe(null);
    expect(s.node(-1)).toBe(NONE);
  });
});

describe("legendOf", () => {
  it("lists a class to a line, its own colours first", () => {
    const { s } = shadesOf(ROWS, 3);
    const list = legendOf(s);
    expect(list.map((c) => c.id)).toEqual(["code", "video"]);
    expect(list[0]!.items.map((x) => x.id)).toEqual(["code/rust", "code/python", "code/build"]);
    expect(list[0]!.bytes).toBe(1200);
    expect(list[0]!.items.every((x) => x.own)).toBe(true);
  });

  it("counts what is mixed in its class, a class that has nothing else too", () => {
    const { s } = shadesOf([[Kind.FILE, 500, "code/source", 100, "code/rust", 100], [Kind.COLLAPSED, 300, "code/build", 50, "code/native", 50, 90], [Kind.COLLAPSED, 700, "game/packs", 45, "game/packs", 45, 100]], 2);
    const list = legendOf(s);
    expect(list.map((c) => [c.id, c.bytes, c.items.length, c.mixed !== null])).toEqual([["code", 800, 1, true], ["game", 700, 0, true]]);
    expect(list[1]!.mixed).toBe(tintOf(palette().treemap.collapsed, family(tree.index("game", 1))[0]!));
    // a little of it is counted, not listed; alone it is
    const few = legendOf(shadesOf([[Kind.FILE, 9900, "code/source", 100, "code/rust", 100], [Kind.COLLAPSED, 60, "code/build", 50, "code/native", 50, 90], [Kind.COLLAPSED, 40, "game/packs", 45, "game/packs", 45, 100]], 2).s);
    expect(few.map((c) => [c.id, c.bytes, c.mixed !== null])).toEqual([["code", 9960, false], ["game", 40, true]]);
  });

  it("puts the class that is looked at alone first", () => {
    expect(legendOf(shadesOf(ROWS, 3, tree.index("video", 1)).s).map((c) => c.id)).toEqual(["video", "code"]);
  });
});
