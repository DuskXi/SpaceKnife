// 「一类一色」 in a picture (visual/oneHue.ts, UI-VZ-39): which blocks have their class's colour, which go
// with what is around them, and that a picture of more levels is no more restless than one of fewer.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ThemeName } from "@design/tokens";

import { apart, familyOf, foldsOf, hexOfRgb, labelContrast, ShadeBook } from "@/lib/classShades";
import { NONE } from "@/lib/classTree";
import { testTree } from "@/lib/testing/classTree";
import { applyClassScheme, applyTheme, palette } from "@/lib/theme";
import { fillOf, levelGround, paint, type RGBA, rgba, STRIDE } from "@/treemap/paint";

import { folderFill, ringFill } from "./colors";
import { Kind } from "./frame";
import { shadeRows } from "./kinds";
import { toLch } from "./oklch";
import { encodeFrame, type FixtureRow } from "./testing/fixtures";
import type { RectFrame, RowKinds } from "./types";

const tree = testTree();
const TOPS = tree.nodes.filter((n) => n.level === 1).map((n) => n.id);
const base = (id: string) => (palette().treemap.class as Record<string, string>)[id]!;
const family = (top: number) => familyOf(tree.at(top)!.id, base(tree.at(top)!.id), false);
const folds = (top: number) => foldsOf(tree.at(top)!.id, base(tree.at(top)!.id), false);
const fold = (id: string) => foldsOf(id, base(id), false)[0]!;

/** kind, parent row, size, width and height, group, percent of the group, percent of the class */
type Row = [number, number, number, [number, number], string, number?, number?];
function frameOf(rows: Row[], layout: "drawlist.v1" | "flame.v1" = "drawlist.v1"): RectFrame {
  const list = rows.map(([kind, parent, size, [w, h]], i): FixtureRow => {
    let depth = 1;
    for (let p = parent; p >= 0; p = rows[p]![1]) depth++;
    return { key: i + 1, node: i + 1, parent, kind, depth, geo: [0, 0, w, h], size: BigInt(size), name: `n${i}` };
  });
  const f = encodeFrame(layout, list).frame as RectFrame;
  const first = { 1: tree.node(1, 0), 2: tree.node(2, 0), 3: tree.node(3, 0) };
  const u8 = (of: (r: Row) => number) => Uint8Array.from(rows, of);
  const none = (r: Row) => r[0] === Kind.FOLDER;
  f.kinds = {
    top: u8((r) => (none(r) ? 255 : tree.index(r[4].split("/")[0]!, 1) - first[1])),
    mid: u8((r) => (none(r) ? 255 : tree.index(r[4], 2) - first[2])),
    detail: u8(() => 255),
    topShare: u8((r) => (none(r) ? 0 : (r[6] ?? r[5] ?? 100))),
    midShare: u8((r) => (none(r) ? 0 : (r[5] ?? 100))),
    detailShare: u8(() => 0),
  } satisfies RowKinds;
  return f;
}
function dress(f: RectFrame, level: 1 | 2 | 3 = 2, only = NONE): RectFrame {
  f.shades = shadeRows(f, f.kinds!, { tree, book: new ShadeBook(tree), level, only, family, folds });
  return f;
}
const fill = (f: RectFrame, i: number) => hexOfRgb(fillOf(f, i, "class", TOPS));
const hueOf = (hex: string) => toLch(rgba(hex))[2];
const turn = (a: string, b: string) => Math.abs(Math.atan2(Math.sin(hueOf(a) - hueOf(b)), Math.cos(hueOf(a) - hueOf(b)))) * (180 / Math.PI);
const grey = () => palette().treemap.collapsed.toUpperCase();
const options = { dpr: 1, colorMode: "class" as const, classIds: TOPS, hovered: -1, scanning: false, formatSize: (b: number) => `${b} B`, formatInt: (n: number) => `${n}` };

beforeEach(() => void applyClassScheme("single"));
afterEach(() => {
  applyTheme("dark");
  applyClassScheme("several");
});

const [BIG, MIDDLE, SMALL_, TINY] = [[200, 100], [60, 50], [30, 30], [12, 12]] as [number, number][];

describe.each(["dark", "light"] as ThemeName[])("%s", (theme) => {
  beforeEach(() => void applyTheme(theme));

  it("gives a large folded folder its class's own colour, and a small one what is around it", () => {
    const f = dress(
      frameOf([
        [Kind.FOLDER, -1, 1000, [900, 600], ""],
        [Kind.COLLAPSED, 0, 700, BIG, "image/picture"],
        [Kind.COLLAPSED, 0, 100, SMALL_, "image/picture"],
        [Kind.COLLAPSED, 0, 100, SMALL_, "game/packs"],
        [Kind.COLLAPSED, 0, 100, MIDDLE, "game/packs"],
      ]),
    );
    expect(tree.at(f.shades!.one!.uniform(0))?.id).toBe("image");
    expect(fill(f, 1)).toBe(fold("image"));
    // among its own: of its hue, nearer to the ground
    expect(turn(fill(f, 2), fold("image"))).toBeLessThan(12);
    expect(apart(fill(f, 2), grey())).toBeLessThan(apart(fold("image"), grey()));
    // among others: nothing until it is large enough
    expect(fill(f, 3)).toBe(grey());
    expect(fill(f, 4)).not.toBe(grey());
    expect(turn(fill(f, 4), fold("game"))).toBeLessThan(15);
  });

  it("keeps a part of the picture in its colour when it is opened", () => {
    const closed = dress(frameOf([[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.COLLAPSED, 0, 1000, [880, 560], "game/packs"]]));
    const inside: Row[] = Array.from({ length: 40 }, () => [Kind.COLLAPSED, 1, 20, SMALL_, "game/packs"]);
    const open = dress(frameOf([[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.FOLDER, 0, 1000, [880, 560], ""], ...inside, [Kind.MORE, 1, 200, MIDDLE, "game/packs"]]));
    // (「+N 项」 has little of the colour: nearly the grey, its hue says less)
    for (let i = 2; i < open.count; i++) expect(turn(fill(open, i), fill(closed, 1)), `${i}`).toBeLessThan(open.kind[i] === Kind.MORE ? 35 : 25);
    const plain = levelGround({ ...open, shades: null } as RectFrame, 1, options);
    const own = levelGround(open, 1, options);
    expect(apart(hexOfRgb(own), hexOfRgb(plain))).toBeGreaterThan(0.02);
    expect(turn(hexOfRgb(own), fold("game"))).toBeLessThan(35);
  });

  it("does not become more restless with more levels", () => {
    /** Of all neighbours in a folder: how many are of another hue, or colour beside grey. */
    const restless = (f: RectFrame) => {
      let [n, all] = [0, 0];
      for (let i = 1; i < f.count; i++) {
        if (f.kind[i] === Kind.FOLDER || f.kind[i - 1] === Kind.FOLDER || f.parent[i] !== f.parent[i - 1]) continue;
        const [a, b] = [fill(f, i - 1), fill(f, i)];
        const [ca, cb] = [a, b].map((x) => toLch(rgba(x))[1] > 0.035);
        all++;
        if (ca !== cb || (ca && cb && turn(a, b) > 20)) n++;
      }
      return n / all;
    };
    const mixed = ["code/build", "image/picture", "code/source", "exec/program", "data/files", "code/packages"];
    // the same bytes, once in a few large blocks and once in many small ones
    const few: Row[] = [[Kind.FOLDER, -1, 1200, [900, 600], ""], ...Array.from({ length: 12 }, (_, i): Row => [Kind.COLLAPSED, 0, 100, BIG, mixed[i % 6]!])];
    const many: Row[] = [[Kind.FOLDER, -1, 1200, [900, 600], ""], ...Array.from({ length: 120 }, (_, i): Row => [Kind.COLLAPSED, 0, 10, SMALL_, mixed[i % 6]!])];
    expect(restless(dress(frameOf(few)))).toBeGreaterThan(0.3);
    expect(restless(dress(frameOf(many)))).toBe(0);
    // the first scheme's way: every one of them in its own
    const before = frameOf(many);
    before.shades = shadeRows(before, before.kinds!, { tree, book: new ShadeBook(tree), level: 2, only: NONE, family: (t) => familyOf(tree.at(t)!.id, base(tree.at(t)!.id), false, "several") });
    expect(restless(before)).toBeGreaterThan(0.3);
  });

  it("tells a file's group where it is large, its class where it is small, and lets a tiny one step back", () => {
    const rows = (size: [number, number]): Row[] => [[Kind.FILE, -1, 900, [500, 400], "code/source"], [Kind.FILE, -1, 600, size, "code/build"]];
    const [large, small, tiny] = [BIG, [45, 40] as [number, number], TINY].map((size) => dress(frameOf(rows(size))));
    expect(fill(large!, 1)).toBe(family(tree.index("code", 1))[1]);
    expect(fill(small!, 1)).toBe(family(tree.index("code", 1))[0]);
    expect(apart(fill(tiny!, 1), fold("code"))).toBeLessThan(apart(base("code"), fold("code")));
    expect(turn(fill(tiny!, 1), base("code"))).toBeLessThan(15);
  });

  it("leaves every label readable, whatever the size of the block", () => {
    for (const id of TOPS)
      for (const kind of [Kind.FILE, Kind.SMALL, Kind.COLLAPSED])
        for (const size of [BIG, MIDDLE, [45, 40] as [number, number], SMALL_, TINY]) {
          const group = tree.at(tree.children(tree.index(id, 1))[0]!)!.id;
          const f = dress(frameOf([[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.COLLAPSED, 0, 900, BIG, group], [kind, 0, 100, size, group]]));
          expect(labelContrast(fill(f, 2)), `${id} ${kind} ${size} ${fill(f, 2)}`).toBeGreaterThanOrEqual(4.5);
        }
  });

  it("is the same at 「粗」, by class alone", () => {
    const rows: Row[] = [[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.COLLAPSED, 0, 600, BIG, "game/packs", 40, 100], [Kind.FILE, 0, 300, BIG, "game/program"], [Kind.COLLAPSED, 0, 100, SMALL_, "game/packs", 40, 100]];
    const f = dress(frameOf(rows), 1);
    expect(fill(f, 1)).toBe(fold("game"));
    expect(fill(f, 2)).toBe(base("game"));
    expect(turn(fill(f, 3), fold("game"))).toBeLessThan(15);
    expect(tree.at(f.shades!.node(1))?.id).toBe("game");
  });
});

it("counts neither free space nor what is unknown as another class", () => {
  const f = dress(frameOf([[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.COLLAPSED, 0, 200, BIG, "video/film"], [Kind.FREE, 0, 700, BIG, "other/config"], [Kind.UNKNOWN, 0, 100, BIG, "other/config"]]));
  expect(tree.at(f.shades!.one!.uniform(0))?.id).toBe("video");
  // folders that wait for the scan may hold anything
  const g = dress(frameOf([[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.COLLAPSED, 0, 200, BIG, "video/film"], [Kind.PENDING, 0, 700, BIG, "video/film"]]));
  expect(g.shades!.one!.uniform(0)).toBe(NONE);
});

it("says nothing by colour of what is in no class, and of 「其他」", () => {
  const f = dress(frameOf([[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.COLLAPSED, 0, 500, BIG, "other/config"], [Kind.COLLAPSED, 0, 500, BIG, "code/source", 40, 60]]));
  expect([fill(f, 1), fill(f, 2)]).toEqual([grey(), grey()]);
  expect(levelGround(f, 0, options)).toEqual(levelGround({ ...f, shades: null } as RectFrame, 0, options));
});

it("leaves 「只看这一类」 as it is, and has nothing to say in another colour mode", () => {
  const rows: Row[] = [[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.COLLAPSED, 0, 600, BIG, "game/packs"], [Kind.COLLAPSED, 0, 400, BIG, "video/film"]];
  const f = dress(frameOf(rows), 2, tree.index("game", 1));
  expect(f.shades!.one).toBeNull();
  const g = dress(frameOf(rows));
  for (const colorMode of ["flat", "time"] as const) {
    expect(levelGround(g, 0, { ...options, colorMode })).toEqual(levelGround({ ...g, shades: null } as RectFrame, 0, { ...options, colorMode }));
    expect(hexOfRgb(fillOf(g, 1, colorMode, TOPS))).toBe(grey());
  }
});

it("draws what is in a folder of one class closer together, and nothing else", () => {
  const rows = (other: string): Row[] => [[Kind.FOLDER, -1, 1000, [900, 600], ""], [Kind.COLLAPSED, 0, 500, BIG, "game/packs"], [Kind.COLLAPSED, 0, 500, BIG, other]];
  const width = (f: RectFrame, i: number) => {
    const p = paint(f, options);
    // the folder and its header, then a block each
    return p.instances[(i + 1) * STRIDE + 2];
  };
  expect(width(dress(frameOf(rows("game/program"))), 1)).toBe(BIG[0] + 1);
  expect(width(dress(frameOf(rows("video/film"))), 1)).toBe(BIG[0]);
});

it("tinges an open folder's bar in the flame graphs too", () => {
  const f = dress(frameOf([[Kind.FOLDER, -1, 1000, [900, 28], ""], [Kind.COLLAPSED, 0, 1000, [900, 28], "video/film"]], "flame.v1"));
  const s = { colorMode: "class" as const, classIds: TOPS, classColors: [] };
  const open = hexOfRgb(folderFill(f, 0, s) as RGBA);
  expect(open).not.toBe(hexOfRgb(ringFill(1)));
  expect(hexOfRgb(folderFill(f, 1, s))).toBe(fold("video"));
  expect(hexOfRgb(folderFill(f, 0, { ...s, colorMode: "flat" }))).toBe(hexOfRgb(ringFill(1)));
});
