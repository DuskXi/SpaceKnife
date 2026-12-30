// @vitest-environment happy-dom
// What the basket's rows stand for in the picture (UI-VZ-38): the place, only a part of it for a
// group of small items, all of them, and nothing of another scan.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { BasketItem, ViewLitParams } from "@/protocol/generated";
import { type AppState, get, resetState, set, type Tab } from "@/state/store";

const lit = vi.hoisted(() => vi.fn(async (_p: ViewLitParams) => ({ generation: 1, nodes: [5], inside: [], levels: 3, outside: 0, missing: 0, total: 1000, seen: 1000 })));
vi.mock("@/state/actions", async (orig) => ({ ...(await orig<typeof import("@/state/actions")>()), call: (_m: string, p: ViewLitParams) => lit(p) }));

import BasketDrawer from "./BasketDrawer.vue";

const item = (i: Partial<BasketItem>): BasketItem =>
  ({ id: i.path, name: "x", kind: "dir", scan_id: "s1", alloc: 100, members: 0, status: "ready", plugin: "", plugin_name: "", during_name: "", facts: null, place: null, tag: null, note: "", rev: 1, volume: "C:\\", ...i }) as BasketItem;

beforeEach(() => {
  vi.useFakeTimers();
  resetState();
  window.sk = { platform: "win32" } as never;
  const frame = { info: { seq: 1, generation: 1 }, rowOf: () => 0 };
  const items = [item({ path: "C:\\old", alloc: 900 }), item({ path: "C:\\docs", kind: "group", members: 12, alloc: 250 }), item({ path: "D:\\far", scan_id: "s2", alloc: 10 })];
  set({
    tabs: [{ id: "t", kind: "scan", scanId: "s1", viewIds: ["v1"], focusedPane: 0, title: "" } as unknown as Tab],
    active: "t",
    views: { v1: { state: { scan_id: "s1" }, frame, info: frame.info } } as unknown as AppState["views"],
    settings: { values: {} } as never,
    basket: { items, freeable: 1160, volumes: [] } as never,
  });
});
afterEach(() => vi.useRealTimers());

it("lights an item's place, a part of it for a group, all that is in this picture, and nothing of another scan", async () => {
  const w = mount(BasketDrawer);
  const over = async (sel: string, n = 0) => {
    lit.mockClear();
    const e = w.findAll(sel)[n]!;
    await e.trigger("mouseenter");
    await vi.advanceTimersByTimeAsync(100);
    const h = get().views.v1!.hint;
    await e.trigger("mouseleave");
    await vi.advanceTimersByTimeAsync(1000);
    return { asked: lit.mock.calls[0]?.[0].paths, h };
  };
  expect(await over(".bk-row-main", 0)).toMatchObject({ asked: ["C:\\old"], h: { nodes: [5] } });
  expect(await over(".bk-row-main", 1)).toMatchObject({ asked: ["C:\\docs"], h: { nodes: [], inside: [{ node: 5, part: 0.25, label: "12 个小项 · 250 B" }] } });
  expect(await over(".bk-row-main", 2)).toEqual({ asked: undefined, h: undefined });
  const all = await over(".bk-total");
  expect(all.asked).toEqual(["C:\\old"]);
  expect(all.h!.says).toContain("另有 2 项没有标出来");
  w.unmount();
});
