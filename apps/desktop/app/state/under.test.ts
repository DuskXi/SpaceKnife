// @vitest-environment happy-dom
// The pointer on a block of the picture: which rows stand for it, only the best ones, after a moment;
// and what a list's edge says when that row is out of sight.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, withDirectives } from "vue";

import { type Point, vPoint } from "@/lib/vPoint";
import { testTree } from "@/lib/testing/classTree";
import type { FilterVocab } from "@/protocol/generated";
import { type AppState, resetState, set, type ViewData } from "@/state/store";
import { Kind } from "@/visual/frame";
import type { VisualFrame } from "@/visual/types";

const call = vi.hoisted(() => vi.fn(async (_m: string, p: { node: number }): Promise<unknown> => ({ path: `C:\\old\\n${p.node}` })));
vi.mock("@/state/actions", () => ({ call }));
import { edges, underPointer } from "./under";

const tree = testTree();
/** 0 a folder, 1 a Rust file in it with a red tag, 2 some small items in it, 3 a film beside it, 4 a
 * folded folder of several kinds of code */
const frame = {
  info: { seq: 1, generation: 1, breadcrumb: [{ key: 50, label: "C:" }] },
  count: 5,
  key: [10, 11, 1 << 30, 13, 14],
  node: [10, 11, -1, 13, 14],
  parent: [-1, 0, 0, -1, -1],
  kind: [Kind.FOLDER, Kind.FILE, Kind.SMALL, Kind.FILE, Kind.COLLAPSED],
  cls: [255, 0, 255, 1, 255],
  tag: [0, 1, 0, 0, 0],
  names: ["old", "a.rs", "", "b.mp4", "src"],
  shades: { tree, node: (r: number) => (r === 1 ? tree.index("code/rust", 3) : r === 3 ? tree.index("video/film", 2) : r === 4 ? tree.index("code", 1) : -1) },
} as unknown as VisualFrame;

const rows: Record<string, Point> = {
  code: { view: "v1", name: "代码", cls: "code", nodes: [50] },
  source: { view: "v1", name: "源代码", cls: "code/source", nodes: [50] },
  rust: { view: "v1", name: "Rust", cls: "code/rust", nodes: [50] },
  elsewhere: { view: "v1", name: "别处的代码", cls: "code", nodes: [77] },
  video: { view: "v1", name: "视频", cls: "video", nodes: [50] },
  folder: { view: "v1", name: "old", nodes: [10] },
  file: { view: "v1", name: "a.rs", nodes: [11] },
  red: { view: "v1", name: "红", tag: "red" },
  blue: { view: "v1", name: "蓝", tag: "blue" },
  path: { view: "v1", name: "old", paths: ["c:\\OLD"] },
  part: { view: "v1", name: "12 个小项", paths: ["C:\\old\\n10"], some: { size: 1, name: "" } },
  nameless: { view: "v1", nodes: [11] },
  other: { view: "v2", name: "a.rs", nodes: [11] },
};
const List = defineComponent({
  props: { ids: { type: Array as () => string[], required: true } },
  setup: (props) => () => h("div", { id: "list", style: { overflowY: "auto" } }, props.ids.map((id) => withDirectives(h("button", { id, key: id }, id), [[vPoint, rows[id]!]]))),
});

let w: ReturnType<typeof mount>;
let top: Record<string, number> = {};
const show = (...ids: string[]) => (w = mount(List, { props: { ids }, attachTo: document.body }));
const under = () => w.findAll("[data-under]").map((e) => e.attributes("id"));
async function over(row: number | null): Promise<void> {
  underPointer("v1", row === null ? null : frame, row ?? -1);
  await vi.advanceTimersByTimeAsync(100);
  await nextTick();
}

beforeEach(() => {
  vi.useFakeTimers();
  resetState();
  top = {};
  set({ vocab: { classes: [{ id: "code" }, { id: "video" }] } as unknown as FilterVocab, settings: { values: {} } as never, views: { v1: { state: { scan_id: "s1", zoom_node: 50 } } as unknown as ViewData } as unknown as AppState["views"] });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const [y, h] = this.id === "list" ? [100, 200] : [top[this.id] ?? 150, 20];
    return { left: 0, top: y, width: 300, height: h, bottom: y + h, right: 300, x: 0, y } as DOMRect;
  });
});
afterEach(async () => {
  await over(null);
  w.unmount();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the rows for the block under the pointer", () => {
  it("are the ones that say it most exactly: the kind, the file, its tag", async () => {
    show("code", "source", "rust", "elsewhere", "video", "folder", "file", "red", "blue", "nameless", "other");
    await over(1);
    expect(under()).toEqual(["rust", "file", "red"]);
    await over(3);
    expect(under()).toEqual(["video"]);
    await over(0); // the folder itself: of no class
    expect(under()).toEqual(["folder"]);
    await over(4); // several kinds of code: the class says it, none of its groups
    expect(under()).toEqual(["code"]);
    await over(null);
    expect(under()).toEqual([]);
  });

  it("are the next larger ones where the finer aren't listed", async () => {
    show("code", "video", "folder");
    await over(1);
    expect(under()).toEqual(["code", "folder"]);
  });

  it("wait for the pointer to rest, then follow it at once", async () => {
    show("rust", "video");
    underPointer("v1", frame, 1);
    await vi.advanceTimersByTimeAsync(40);
    underPointer("v1", null, -1);
    await vi.advanceTimersByTimeAsync(500);
    expect(under()).toEqual([]);
    await over(1);
    underPointer("v1", frame, 3);
    expect(under()).toEqual(["video"]);
    set({ settings: { values: { "appearance.point_lights": false } } as never });
    await over(null);
    await over(1);
    expect(under()).toEqual([]);
  });

  it("are found by path too: what lies in a place, and small items only for a merged block", async () => {
    show("path", "part");
    await over(1);
    expect(under()).toEqual(["path"]);
    await over(2); // its folder is asked for
    expect(call).toHaveBeenLastCalledWith("tree.node", { scan_id: "s1", node: 10 });
    expect(under()).toEqual(["part"]);
  });

  it("are marked again in a list that has changed under a still pointer", async () => {
    show("video");
    await over(1);
    expect(under()).toEqual([]);
    await w.setProps({ ids: ["video", "rust"] });
    await vi.advanceTimersByTimeAsync(1);
    expect(under()).toEqual(["rust"]);
  });

  it("are named at the edge of their list when they are out of sight, and never scrolled to", async () => {
    top = { rust: 900, video: 20 };
    show("rust", "video", "file");
    const scrolled = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrolled;
    await over(1);
    expect(edges.value).toEqual([expect.objectContaining({ up: false, name: "Rust", box: expect.objectContaining({ top: 100, bottom: 300 }) })]);
    await over(3);
    expect(edges.value).toEqual([expect.objectContaining({ up: true, name: "视频" })]);
    await over(null);
    expect(edges.value).toEqual([]);
    expect(scrolled).not.toHaveBeenCalled();
  });
});
