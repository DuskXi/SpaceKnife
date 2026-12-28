import { describe, expect, it } from "vitest";

import { familyOf, hexOfRgb, ShadeBook } from "@/lib/classShades";
import { legendOf } from "@/lib/classLegend";
import { type LevelNo, NONE } from "@/lib/classTree";
import { testTree } from "@/lib/testing/classTree";
import { palette } from "@/lib/theme";
import { decodeFrame } from "@/protocol/rpc";
import { rgba } from "@/treemap/paint";

import { decodeVisualFrame, Kind } from "./frame";
import { shadeRows } from "./kinds";
import { encodeBinary, type FixtureRow, frameInfo, rowColumns } from "./testing/fixtures";

const tree = testTree();
const first = { 1: tree.node(1, 0), 2: tree.node(2, 0), 3: tree.node(3, 0) };
const no = (id: string, level: LevelNo) => tree.index(id, level) - first[level];
/** kind, size, group and its percent, detail and its percent */
type Row = [number, number, string, number, string, number];

function frameOf(rows: Row[]) {
  const list = rows.map(([kind, size], i): FixtureRow => ({ key: i + 1, node: i + 1, parent: -1, kind, depth: 1, geo: [0, 0, 10, 10], size: BigInt(size) }));
  const { columns, names } = rowColumns("drawlist.v1", list);
  const u8 = (f: (r: Row) => number) => Uint8Array.from(rows, f);
  Object.assign(columns, {
    top: u8((r) => no(r[2].split("/")[0]!, 1)),
    top_share: u8(() => 100),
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

  it("puts the class that is looked at alone first", () => {
    expect(legendOf(shadesOf(ROWS, 3, tree.index("video", 1)).s).map((c) => c.id)).toEqual(["video", "code"]);
  });
});
