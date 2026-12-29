import { describe, expect, it } from "vitest";

import { lookColor, purposeColors } from "./look";
import { testTree } from "./testing/classTree";

const tree = testTree();
const colors = { tree, plain: false, hex: (n: number) => `node ${tree.at(n)!.id}`, hues: (id: string) => [0, 1, 2, 3, 4].map((k) => `${id} ${k}`) };
/** A kind's place among the details, as the backend writes it. */
const no = (id: string) => {
  for (let i = 0; ; i++) if (tree.at(tree.node(3, i))!.id === id) return i;
};

describe("lookColor", () => {
  it("is the one its files have in the picture, whatever they are called", () => {
    expect(lookColor(no("game/packs"), tree.version, colors)).toBe("node game/packs");
  });

  it("is 「其他」 where that isn't said, or of another class tree", () => {
    expect(lookColor(null, tree.version, colors)).toBe("other 0");
    expect(lookColor(no("game/packs"), tree.version + 1, colors)).toBe("other 0");
    expect(lookColor(no("game/packs"), tree.version, { ...colors, tree: null })).toBe("other 0");
  });
});

describe("purposeColors", () => {
  const of = (...ids: string[]) => ids.map((id) => ({ detail: no(id) }));
  it("tells two of the same kind apart by another hue of their class", () => {
    expect(purposeColors(of("code/rust", "game/packs", "code/rust", "code/rust"), tree.version, colors)).toEqual(["node code/rust", "node game/packs", "code 0", "code 1"]);
  });
  it("leaves a class its one colour at 「粗」", () => {
    const plain = { ...colors, plain: true, hex: () => "one" };
    expect(purposeColors(of("code/rust", "code/rust"), tree.version, plain)).toEqual(["one", "one"]);
  });
});
