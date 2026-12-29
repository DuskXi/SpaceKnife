import { describe, expect, it } from "vitest";

import type { KnownPlace, PathMarks } from "@/protocol/generated";

import { crumbSpans, type KnownSpan, litSpans, type Piece, piecesOf, placeAtEnd, splitPath } from "./knownPath";

const place = (name: string, more: Partial<KnownPlace> = {}): KnownPlace => ({ id: name, name, kind: "game", sure: "known", note: "", why: [], first: null, last: null, pack: null, ...more });
const span = (from: number, to: number, name: string): KnownSpan => ({ from, to, place: place(name) });
const parts = ["C:", "Program Files (x86)", "Steam", "steamapps", "common", "Ember Harbor"];
const steam = [span(2, 4, "Steam 游戏库")];
/** 「C: › … › [Steam › … › common = Steam 游戏库] › Ember Harbor」 */
const read = (list: Piece[], of: readonly string[] = parts): string =>
  list.map((p) => (p.kind === "part" ? of[p.at] : p.kind === "dots" ? "…" : `[${p.plate ? "" : read(p.kids, of)}${p.plate ? p.span.place.name : ""}${p.plate && p.kids.length ? ` › ${read(p.kids, of)}` : ""}]`)).join(" › ");

describe("piecesOf", () => {
  it("gives up the outside first, then the inside, then all but the name; the drive stays longest", () => {
    expect([0, 1, 2, 3, 6, 7].map((cut) => read(piecesOf(6, steam, cut)))).toEqual([
      "C: › Program Files (x86) › [Steam › steamapps › common] › Ember Harbor",
      "C: › … › [Steam › steamapps › common] › Ember Harbor",
      "C: › … › [Steam › … › common] › Ember Harbor",
      "C: › [Steam 游戏库] › Ember Harbor",
      "C: › … › Ember Harbor",
      "Ember Harbor",
    ]);
  });

  it("keeps where one is, inside a place too", () => {
    expect(read(piecesOf(5, steam, 3))).toBe("C: › [Steam 游戏库 › common]");
  });

  it("lets the parts in between go one by one, those near the end last", () => {
    const of = ["C:", "Users", "lenny", ".ollama", "models"];
    expect([2, 1, 0].map((keep) => read(piecesOf(5, [], 1, keep), of))).toEqual(["C: › … › lenny › .ollama › models", "C: › … › .ollama › models", "C: › … › models"]);
    expect(read(piecesOf(6, [span(1, 1, "a")], 1, 2), ["C:", "Steam", "b", "c", "d", "e"])).toBe("C: › [Steam] › … › c › d › e");
  });

  it("keeps the drive before an outer place", () => {
    const of = ["C:", "Dev", "shop", "node_modules"];
    const two = [span(2, 2, "a"), span(3, 3, "npm")];
    expect([3, 6, 7].map((cut) => read(piecesOf(4, two, cut), of))).toEqual(["C: › [a] › [npm › node_modules]", "C: › … › [npm › node_modules]", "[npm › node_modules]"]);
  });

  it("gives up the inner places before the outermost one", () => {
    const both = [span(2, 4, "Steam 游戏库"), span(5, 5, "一个游戏")];
    const of7 = ["C:", "Program Files (x86)", "Steam", "steamapps", "common", "Odyssey", "Content"];
    expect([3, 5, 6].map((cut) => read(piecesOf(7, both, cut), of7))).toEqual(["C: › [Steam 游戏库] › [一个游戏] › Content", "C: › [Steam 游戏库] › Content", "C: › … › Content"]);
  });

  it("does two in a path, one in the other, and none", () => {
    const of = ["C:", "Dev", "shop", "node_modules", "three", "src"];
    expect(read(piecesOf(6, [span(2, 2, "a"), span(3, 3, "b")], 1), of)).toBe("C: › … › [shop] › [node_modules] › … › src");
    expect(read(piecesOf(6, [span(2, 4, "a"), span(3, 3, "b")], 0), of)).toBe("C: › Dev › [shop › [node_modules] › three] › src");
    expect(read(piecesOf(6, [], 1), of)).toBe("C: › … › src");
    expect(read(piecesOf(1, [], 4), of)).toBe("C:");
  });
});

describe("what is pointed out", () => {
  const marks = (spans: [number, number, Partial<KnownPlace>][]): PathMarks => ({ node: 1, path: "", parts, spans: spans.map(([from, to, p]) => ({ from, to, within: null, place: place("x", p) })) });

  it("leaves out what nearly every path leads through", () => {
    const m = marks([[1, 1, { kind: "software", name: "安装软件的地方" }], [2, 4, { name: "Steam 游戏库" }], [5, 5, { name: "一个游戏" }]]);
    expect(litSpans(m).map((s) => s.place.name)).toEqual(["Steam 游戏库", "一个游戏"]);
    expect(litSpans(null)).toEqual([]);
  });

  it("names the innermost place that ends with the folder, a general one too", () => {
    expect(placeAtEnd(marks([[2, 5, { name: "a" }], [5, 5, { name: "b" }]]))?.name).toBe("b");
    expect(placeAtEnd(marks([[2, 4, { name: "a" }]]))).toBe(null);
    expect(placeAtEnd(marks([[5, 5, { kind: "system", name: "Windows 系统" }]]))?.name).toBe("Windows 系统");
  });
});

describe("splitPath", () => {
  it("keeps the root in one piece, as the backend does", () => {
    expect(splitPath("C:\\Games\\Steam")).toEqual(["C:\\", "Games", "Steam"]);
    expect(splitPath("C:\\")).toEqual(["C:\\"]);
    expect(splitPath("\\\\nas\\media\\films")).toEqual(["\\\\nas\\media\\", "films"]);
    expect(splitPath("/home/lenny")).toEqual(["/", "home", "lenny"]);
  });
});

describe("crumbSpans", () => {
  it("counts from the scanned place, which may be some parts deep", () => {
    const m = { node: 1, path: "", parts, spans: [{ from: 2, to: 4, within: null, place: place("Steam") }] };
    expect(crumbSpans(m, 6).map((s) => [s.from, s.to])).toEqual([[2, 4]]);
    // the scan is of 「…\Steam\steamapps」: its first crumb is in the place already
    expect(crumbSpans(m, 3).map((s) => [s.from, s.to])).toEqual([[0, 1]]);
    expect(crumbSpans(m, 1)).toEqual([]);
    expect(crumbSpans(null, 3)).toEqual([]);
  });
});
