import { describe, expect, it } from "vitest";

import { type Inside, lookColor, nodeOfLook } from "./look";
import { NONE } from "./classTree";
import { testTree } from "./testing/classTree";

const tree = testTree();
const inside = (sizes: Record<string, number>): Inside => new Map(Object.entries(sizes).map(([id, b]) => [tree.index(id, 3), b]));
const at = (word: string, bytes: number, sizes: Record<string, number>) => tree.at(nodeOfLook(word, bytes, tree, inside(sizes)))?.id ?? null;

describe("nodeOfLook", () => {
  it("is the largest kind of its own in the folder", () => {
    expect(at("source_code", 100, { "code/rust": 70, "code/python": 30, "video/mp4": 900 })).toBe("code/rust");
    expect(at("text_and_settings", 50, { "doc/txt": 10, "other/config": 40 })).toBe("other/config");
  });

  it("is what its files are where a folder decides about them", () => {
    // a project: weights and checkpoints are its data
    expect(at("training_checkpoints", 100, { "code/data": 120, "code/rust": 5 })).toBe("code/data");
    expect(at("pictures", 100, { "code/media": 120 })).toBe("code/media");
    // a game's films, a program's pictures
    expect(at("video", 100, { "game/video": 100, "video/mp4": 5 })).toBe("game/video");
    expect(at("pictures", 100, { "exec/in-image": 100 })).toBe("exec/in-image");
    // build output and installed packages: all of it, code too
    expect(at("programs", 100, { "code/build-folder": 700, "code/rust": 50 })).toBe("code/build-folder");
    expect(at("source_code", 300, { "code/installed": 330, "code/typescript": 40 })).toBe("code/installed");
  });

  it("is where about as much is, when several could be it", () => {
    // a web project: its packages, its bundles and what is in its repository
    const web = { "code/installed": 330, "code/build-folder": 62, "code/data": 90, "code/typescript": 70 };
    expect(at("version_history", 90, web)).toBe("code/data");
    expect(at("source_code", 420, web)).toBe("code/installed");
    // named for these files goes first
    expect(at("pictures", 50, { "code/media": 200, "code/build-folder": 50 })).toBe("code/media");
  });

  it("is what the tree calls it where the two go by different things", () => {
    expect(at("model_weights", 76, { "data/checkpoint": 100 })).toBe("data/checkpoint");
    expect(at("model_weights", 76, { "data/checkpoint": 900, "data/weights": 70 })).toBe("data/weights");
    expect(at("installers", 100, { "exec/exe": 100 })).toBe("exec/exe");
  });

  it("isn't taken for something else that only is larger", () => {
    // a whole drive: files of unknown kinds are in games as well
    expect(at("unknown_extension", 500, { "other/unknown": 160, "game/packs": 900, "exec/in-image": 120 })).toBe("other/unknown");
    expect(at("unknown_extension", 500, { "other/unknown": 60, "game/packs": 520, "exec/in-image": 390 })).toBe("game/packs");
    expect(at("pictures", 500, { "game/packs": 520, "exec/in-image": 390 })).toBe("exec/in-image");
    expect(at("pictures", 100, { "image/jpeg": 95, "code/media": 900 })).toBe("image/jpeg");
  });

  it("is its first where nothing is known of the folder, and none where the tree has nothing like it", () => {
    expect(at("training_checkpoints", 100, {})).toBe("data/checkpoint");
    expect(at("virtual_disks", 100, {})).toBe("archive/vm");
    expect(at("map_data", 100, { "other/unknown": 100 })).toBe(null);
    expect(nodeOfLook("chat", 1, tree, new Map())).toBe(NONE);
  });
});

describe("lookColor", () => {
  const colors = { tree, plain: false, hex: (n: number) => `node ${tree.at(n)!.id}`, hues: (id: string) => [0, 1, 2, 3, 4].map((k) => `${id} ${k}`) };
  it("is the picture's; for what is in no class a hue that is written down, its class's at 「粗」", () => {
    expect(lookColor("archives", 1, colors, new Map())).toBe("node archive/compressed");
    expect(lookColor("medical_images", 1, colors, new Map())).toBe("image 4");
    expect(lookColor("medical_images", 1, { ...colors, plain: true }, new Map())).toBe("image 0");
    // a backend without the class tree
    expect(lookColor("archives", 1, { ...colors, tree: null, plain: true }, new Map())).toBe("archive 0");
    expect(lookColor("something new", 1, colors, new Map())).toBe("other 0");
  });
});
