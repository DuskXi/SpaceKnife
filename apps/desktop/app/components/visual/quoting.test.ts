// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ref } from "vue";

import type { SkApi } from "@/shared/api";
import { get, resetState, set } from "@/state/store";
import { Kind } from "@/visual/frame";
import { encodeFrame } from "@/visual/testing/fixtures";
import { treemapGeometry } from "@/visual/treemap/geometry";
import type { RectFrame, VisualGeometry } from "@/visual/types";

const calls = vi.hoisted(() => ({ call: vi.fn(async (m: string, p: Record<string, unknown>): Promise<unknown> => (m === "plugin.quote" ? { given: (p.keys as number[]).length, total: (p.keys as number[]).length } : m === "plugin.list" ? { plugins: [] } : {})), viewCall: vi.fn() }));
vi.mock("@/state/actions", async (original) => ({ ...(await original<object>()), ...calls }));

import { quote } from "@/state/quote";

import { useQuoting } from "./quoting";

const row = (key: number, parent: number, geo: [number, number, number, number], kind: number = Kind.FILE) => ({ key, node: key, parent, kind, depth: 1, geo, size: 1n });
/** A folder with two files, a file beside it, the free space; in a picture twice as dense as the window. */
const picture = (generation = 1, more: Partial<{ seq: number }> = {}) =>
  encodeFrame<RectFrame>("drawlist.v1", [row(1, -1, [0, 0, 200, 200], Kind.FOLDER), row(2, 0, [4, 40, 80, 140]), row(3, 0, [100, 40, 80, 140]), row(4, -1, [220, 0, 100, 200]), row(5, -1, [330, 0, 70, 200], Kind.FREE)], { width: 400, height: 200, generation, ...more }).frame;

const at = (x: number, y: number, how: object = {}) => ({ isTrusted: true, button: 0, pointerId: 1, clientX: x, clientY: y, ctrlKey: true, metaKey: false, preventDefault: () => undefined, ...how }) as unknown as PointerEvent;
const key = (type: string, k: string) => window.dispatchEvent(new KeyboardEvent(type, { key: k }));
const offer = (id: string, quotes = true) => ({ id, name: id, description: "", icon: "", source: "official" as const, commands: [], places: [], quotes });
const plugin = (id: string, more: object = {}) => ({ id, name: id, view: `v-${id}`, phase: "ready", at: "right", hidden: false, opens: ["right"], ...more }) as never;
const told = () => calls.call.mock.calls.filter(([m]) => m === "plugin.quote").map(([, p]) => [p.view, p.keys]);

let f = picture();
const make = () => useQuoting({ viewId: () => "v1", host: ref(null), picture: () => ({ f, g: treemapGeometry as unknown as VisualGeometry, rect: { left: 0, top: 0, width: 200, height: 100 } as DOMRect }), name: () => "它" });

beforeEach(() => {
  resetState();
  vi.clearAllMocks();
  f = picture();
  window.sk = { platform: "win32", plugins: { inFront: async () => false } } as unknown as SkApi;
  set({ tabs: [{ id: "t", kind: "scan", scanId: "s1", viewIds: ["v1"], focusedPane: 0 }] as never, active: "t", views: { v1: { state: { scan_id: "s1" }, info: { generation: 1 } } } as never, pluginOffers: [offer("a"), offer("b", false)], plugin: plugin("a") });
});
afterEach(() => vi.restoreAllMocks());

it("takes what a frame has in it, with Ctrl held, and gives it when that is let go", async () => {
  const q = make();
  q.onDown(at(45, 30)); // in the folder, between its files' tops
  q.onMove(at(46, 31));
  expect(q.picked.value).toBeNull(); // no drag yet
  q.onMove(at(130, 60));
  expect(q.picked.value).toMatchObject({ n: 2, frame: { x: 90, y: 60, w: 170, h: 60 } }); // the second file, the one beside
  expect(q.picked.value!.path).toContain("M");
  q.onUp(at(130, 60));
  expect([q.took(), q.took(), q.was(), told()]).toEqual([true, false, true, []]);
  // one more, and one of them not
  for (const x of [20, 125]) (q.onDown(at(x, 50)), q.onUp(at(x, 50)));
  expect([q.picked.value!.n, q.picked.value!.frame]).toEqual([2, null]);
  key("keyup", "Control");
  await vi.waitFor(() => expect(told()).toEqual([["v-a", [3, 2]]]));
  expect(calls.call).toHaveBeenCalledWith("plugin.quote", { view: "v-a", view_id: "v1", generation: 1, from: "items", keys: [3, 2], which: "" });
  expect(q.picked.value).toBeNull();
});

it("a folder that is all in the frame is one, and the free space is none", () => {
  const q = make();
  q.onDown(at(3, 2)); // (nobody can begin outside: from its edge)
  q.onMove(at(160, 90));
  expect(q.picked.value!.n).toBe(3); // short of all of the folder: what is in it
  q.onMove(at(196, 97));
  expect(q.picked.value).toMatchObject({ n: 2, frame: { x: 0, y: 0, w: 400, h: 200 } });
  q.onUp(at(196, 97, { ctrlKey: false })); // the key was let go first
  expect(q.picked.value).toBeNull();
  return vi.waitFor(() => expect(told()).toEqual([["v-a", [1, 4]]]));
});

it("is given when the key's end comes before the button's, whatever that says of the key", async () => {
  const q = make();
  const frame = () => (q.onDown(at(3, 2)), q.onMove(at(196, 97)));
  frame();
  key("keyup", "Control");
  expect(told()).toEqual([]); // (what is in the frame is known when the button is up)
  q.onUp(at(196, 97)); // (it says that Ctrl is held: WebKitGTK, when both are let go at once)
  expect(q.picked.value).toBeNull();
  await vi.waitFor(() => expect(told()).toEqual([["v-a", [1, 4]]]));
  // let go and pressed once more before the button is up: held
  frame();
  key("keyup", "Control");
  key("keydown", "Control");
  q.onUp(at(196, 97));
  expect([q.picked.value!.n, told().length]).toEqual([2, 1]);
  key("keyup", "Control");
  await vi.waitFor(() => expect(told()).toHaveLength(2));
});

it("is over with Esc, another key, the window left, or another picture; a file's change alone isn't one", () => {
  const q = make();
  const pick = () => (q.onDown(at(20, 50)), q.onUp(at(20, 50)));
  for (const end of [() => key("keydown", "Escape"), () => key("keydown", "c"), () => window.dispatchEvent(new Event("blur")), () => ((f = picture(2)), q.drawn())]) {
    pick();
    expect(q.picked.value!.n).toBe(1);
    end();
    expect(q.picked.value).toBeNull();
    key("keyup", "Control");
  }
  pick();
  f = picture(2, { seq: 9 });
  q.drawn();
  expect(q.picked.value!.n).toBe(1);
  expect(told()).toEqual([]);
});

it("is nothing without a plugin that takes it, nor by a made-up event, nor in a comparison", () => {
  const q = make();
  // (then a click with Ctrl held is a click, and a double click one, as without plugins)
  const no = () => (q.onDown(at(20, 50)), q.onUp(at(20, 50)), expect([q.picked.value, q.took(), q.was()]).toEqual([null, false, false]));
  q.onDown(at(20, 50, { isTrusted: false }));
  expect(q.picked.value).toBeNull();
  set({ views: { v1: { state: { scan_id: "c", compare: {} } } } as never });
  no();
  set({ views: { v1: { state: { scan_id: "s1" } } } as never, pluginOffers: [offer("b", false)] });
  no();
});

it("asks for which, when none that takes it is open", () => {
  set({ plugin: plugin("b") });
  quote({ viewId: "v1", generation: 1, from: "items", keys: [2] }, { x: 5, y: 6 });
  expect(get().quoteMenu).toMatchObject({ x: 5, y: 6, quote: { keys: [2] } });
  expect(told()).toEqual([]);
});

it("a block dragged to the plugin's page goes there; elsewhere it is let go", async () => {
  const place = document.body.appendChild(Object.assign(document.createElement("div"), { className: "plugin-place" }));
  vi.spyOn(place, "getBoundingClientRect").mockReturnValue({ left: 300, top: 0, right: 500, bottom: 400 } as DOMRect);
  const q = make();
  const plain = { ctrlKey: false };
  const drag = (x: number) => (q.onDown(at(20, 50, plain)), q.onMove(at(60, 50, plain)), expect(get().quoteDrag).toMatchObject({ over: false, what: "它" }), q.onMove(at(x, 50, plain)), q.onUp(at(x, 50, plain)));
  drag(250);
  expect([get().quoteDrag, q.took(), told()]).toEqual([null, true, []]);
  drag(400);
  await vi.waitFor(() => expect(told()).toEqual([["v-a", [2]]]));
  // a click stays one
  q.onDown(at(20, 50, plain));
  q.onUp(at(20, 50, plain));
  expect(q.took()).toBe(false);
  // to one that doesn't take it nothing is dragged
  set({ plugin: plugin("b") });
  q.onDown(at(20, 50, plain));
  q.onMove(at(60, 50, plain));
  expect(get().quoteDrag).toBeNull();
  place.remove();
});
