// @vitest-environment happy-dom
// What a plugin says beside the blocks it marked: whose words they are, plain text, the program's
// own names for the numbers, and that the line above the picture says it when there is no room.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { markRaw, nextTick } from "vue";

const calls = vi.hoisted(() => ({ call: vi.fn(async (_m: string, p: { node: number }) => ({ path: `C:\\Users\\lenny\\${p.node}`, node: { id: p.node, name: `folder ${p.node}`, alloc: 1024 ** 3 } })), putBack: vi.fn(), dismissMoved: vi.fn() }));
vi.mock("@/state/actions", () => ({ call: calls.call }));
vi.mock("@/state/pluginShow", () => ({ putBack: calls.putBack, dismissMoved: calls.dismissMoved }));

import PluginMoved from "@/components/plugins/PluginMoved.vue";
import { lightUp } from "@/state/marks";
import { get, patchView, resetState, set, type Tab } from "@/state/store";
import { Kind } from "@/visual/frame";
import { type MarkPick, markSet } from "@/visual/marks";
import { encodeFrame } from "@/visual/testing/fixtures";
import { treemapGeometry } from "@/visual/treemap/geometry";
import type { RectFrame } from "@/visual/types";

import MarkNote, { type NoteAbout } from "./MarkNote.vue";

const by = { id: "a", name: "AI 助手" };
const NOTE = '最占地方的 <b>在这里</b> <a href="https://example.com">x</a>';
const tab = { id: "t1", kind: "scan", scanId: "s1", viewIds: ["v1"], focusedPane: 0, title: "" } as unknown as Tab;

const NONE: [number, number, number, number] = [0, 0, 0, 0];
/** Blocks of a 1000 × 600 picture, all of them marked. */
function about(...geo: [number, number, number, number][]): NoteAbout {
  const f = encodeFrame<RectFrame>("drawlist.v1", geo.map((g, i) => ({ key: i + 1, node: i + 1, parent: -1, kind: Kind.FILE, depth: 1, geo: g, size: 1n })), { width: 1000, height: 600 }).frame;
  const set_ = markSet(treemapGeometry, f, { rows: geo.map((_, i) => i), light: false } satisfies MarkPick, 1, { accent: NONE, ink: NONE, tintOf: () => ({ both: NONE, rest: NONE, band: null }), measure: () => 0 });
  const said = { generation: 1, nodes: geo.map((_, i) => i + 1), by, note: NOTE };
  patchView("v1", { marks: said, noted: undefined });
  return markRaw({ said: markRaw(said), set: set_, w: 1000, h: 600 }); // (as the host hands it over; mount() would wrap it)
}
const settled = async () => {
  for (let i = 0; i < 5; i++) (await Promise.resolve(), await nextTick());
};

beforeEach(() => {
  resetState();
  set({ tabs: [tab], active: "t1", views: { v1: { state: { scan_id: "s1" } } as never }, moved: { by, shown: true, note: NOTE, tabs: ["t1"], opened: [] } });
  // happy-dom lays nothing out
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(240);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
});
afterEach(() => vi.restoreAllMocks());

it("says first whose words they are, and shows them as plain text", async () => {
  const w = mount(MarkNote, { props: { about: about([400, 200, 200, 100]), viewId: "v1" } });
  await settled();
  expect(w.find(".mark-note").text().startsWith("插件「AI 助手」说")).toBe(true);
  expect(w.find("p").text()).toBe(NOTE);
  expect(w.findAll("p *, a")).toHaveLength(0);
  expect(w.find("ul").exists()).toBe(false); // the block has its name on it
  expect(w.findAll("line")).toHaveLength(2);
  expect(w.findAll("button, input")).toHaveLength(0);
});

it("isn't said twice: beside the marks, or in the line above the picture", async () => {
  const line = mount(PluginMoved, { props: { tab } });
  const w = mount(MarkNote, { props: { about: about([400, 200, 200, 100]), viewId: "v1" } });
  await settled();
  expect(get().views.v1!.noted).toBe(true);
  expect(line.text()).toContain("插件「AI 助手」切换了视图");
  expect(line.text()).not.toContain("最占地方");
  expect(line.findAll("button")).toHaveLength(2); // the way back and × stay
  // the block fills the picture now: no room
  await w.setProps({ about: about([0, 0, 1000, 600]) });
  await settled();
  expect(get().views.v1!.noted).toBe(false);
  expect(w.find(".mark-layer").classes()).toContain("off");
  expect(line.text()).toContain("最占地方");
});

it("names what the numbers stand for as the scan has it, and counts what doesn't fit", async () => {
  const nine = Array.from({ length: 9 }, (_, i): [number, number, number, number] => [i * 60, 10, 50, 40]);
  const w = mount(MarkNote, { props: { about: about(...nine), viewId: "v1" } });
  await settled();
  const items = w.findAll("li").map((x) => x.text());
  expect(items).toHaveLength(7);
  expect(items[0]).toBe("1folder 11.0 GB");
  expect(items[6]).toBe("还有 3 处");
  expect(w.findAll("line")).toHaveLength(0);
  expect(calls.call).toHaveBeenCalledWith("tree.node", { scan_id: "s1", node: 9 });
});

it("names a block that is too small for its name", async () => {
  const w = mount(MarkNote, { props: { about: about([400, 200, 6, 6]), viewId: "v1" } });
  await settled();
  expect(w.findAll("li").map((x) => x.text())).toEqual(["folder 11.0 GB"]);
});

it("lights a chart's row for as long as it is asked to", () => {
  lightUp("v1", { generation: 1, nodes: [3, 4] });
  expect(get().views.v1!.hint).toEqual({ generation: 1, nodes: [3, 4] });
  lightUp("v1", { cls: "video", node: 0 });
  expect(get().views.v1!.hint).toEqual({ cls: "video", node: 0 });
  lightUp("v1", null);
  expect(get().views.v1!.hint).toBeUndefined();
  const before = get().views;
  lightUp("v1", null);
  lightUp("gone", null);
  expect(get().views).toBe(before);
});
