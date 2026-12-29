import { describe, expect, it } from "vitest";

import { amountsOf, NONE } from "./classTree";
import { testTree } from "./testing/classTree";

const tree = testTree();
const rust = tree.index("code/rust", 3);

describe("ClassTree", () => {
  it("finds a node by its level's number and by its id, a group of one kind apart from the kind", () => {
    expect(tree.at(tree.node(1, 0))!.name).toBe("Video");
    expect(tree.at(tree.node(2, 0))!.id).toBe("video/film");
    expect(tree.at(tree.node(3, 0))!.id).toBe("video/mp4");
    const [group, kind] = [tree.index("code/vcs", 2), tree.index("code/vcs", 3)];
    expect(group).not.toBe(kind);
    expect(tree.at(kind)!.parent).toBe(group);
  });

  it("is no node for 255 and for a number its level does not have", () => {
    expect(tree.node(1, 255)).toBe(NONE);
    expect(tree.node(1, 10)).toBe(NONE);
    expect(tree.index("code/cobol", 3)).toBe(NONE);
  });

  it("goes up, never down", () => {
    expect(tree.at(tree.up(rust, 2))!.id).toBe("code/source");
    expect(tree.at(tree.up(rust, 1))!.id).toBe("code");
    expect(tree.up(rust, 3)).toBe(rust);
    expect(tree.up(tree.index("code", 1), 2)).toBe(NONE);
    expect(tree.up(NONE, 1)).toBe(NONE);
  });

  it("says what a file is without its group, and nothing twice", () => {
    expect(tree.say(rust)).toBe("Code · Rust");
    expect(tree.say(tree.index("code", 1))).toBe("Code");
    expect(tree.say(NONE)).toBe("");
  });
});

describe("amountsOf", () => {
  it("puts the levels into each other, the largest first, and leaves out what it doesn't know", () => {
    const no = (id: string, level: 1 | 2 | 3) => tree.index(id, level) - tree.index(["video", "video/film", "video/mp4"][level - 1]!, level);
    const out = amountsOf(tree, {
      tops: [{ index: no("code", 1), files: 3, bytes: 30 }, { index: no("video", 1), files: 1, bytes: 90 }],
      mids: [{ index: no("code/source", 2), files: 2, bytes: 10 }, { index: no("code/build", 2), files: 1, bytes: 20 }, { index: no("video/film", 2), files: 1, bytes: 90 }],
      details: [{ index: no("code/rust", 3), files: 2, bytes: 10 }, { index: 200, files: 1, bytes: 1 }],
    });
    expect(out.map((n) => tree.at(n.node)!.id)).toEqual(["video", "code"]);
    expect(out[1]!.kids.map((n) => [tree.at(n.node)!.id, n.bytes])).toEqual([["code/build", 20], ["code/source", 10]]);
    expect(out[1]!.kids[1]!.kids.map((n) => tree.at(n.node)!.name)).toEqual(["Rust"]);
  });
});
