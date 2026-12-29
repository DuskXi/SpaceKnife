// @vitest-environment happy-dom
// Where a plugin is looking (docs/plugins.md, section 5.8): found in the pictures on the screen, again
// when they change, and gone with the plugin.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { calls, lit } = vi.hoisted(() => ({ calls: [] as { view_id: string; paths: string[] }[], lit: { at: {} as object } }));
vi.mock("@/state/actions", () => ({ call: vi.fn(async (_: string, p: { view_id: string; paths: string[] }) => (calls.push(p), lit.at)) }));

import { endOf, type Looking } from "./pluginLook";
import { get, patchView, resetState, set, type ViewData } from "./store";

const view = (scan: string, seq = 1) => ({ state: { scan_id: scan }, info: { seq, generation: 3, root: { key: 1 } } }) as unknown as ViewData;
const looking = (...paths: string[]): Looking => ({ view: "p", name: "助手", places: paths.map((path) => ({ scan_id: "s1", path })) });
const found = (nodes: number[], inside: { key: number; name: string }[] = []) => ({ generation: 3, nodes, inside: inside.map((i) => ({ part: 0.1, level: 2, size: 1, ...i })) });
const looked = (id = "v1") => get().views[id]!.looked;
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  vi.useFakeTimers();
  resetState();
  await pass(1000);
  calls.length = 0;
  lit.at = found([5]);
  set({ tabs: [{ id: "t", kind: "scan", scanId: "s1", viewIds: ["v1", "v2"], focusedPane: 0, title: "x" }], active: "t", views: { v1: view("s1"), v2: view("s2") } });
});
afterEach(() => vi.useRealTimers());

describe("where a plugin is looking", () => {
  it("is in the pictures of that scan, the next place in the place of the last", async () => {
    set({ looking: looking("D:/a", "") });
    await pass();
    expect(calls).toMatchObject([{ view_id: "v1", paths: ["D:/a"] }]);
    expect(looked()).toEqual({ generation: 3, by: "助手", blocks: [{ key: 5, inside: "" }] });
    expect(looked("v2")).toBeUndefined();
    lit.at = found([], [{ key: 7, name: "node_modules" }, { key: 1, name: "x" }]); // 1: the folder shown
    set({ looking: looking("D:/b") });
    await pass();
    expect(looked()!.blocks).toEqual([{ key: 7, inside: "node_modules" }]);
    lit.at = found([1]);
    set({ looking: looking("D:/") });
    await pass();
    expect(looked()).toBeUndefined();
  });

  it("is looked for again in another picture, not too often", async () => {
    set({ looking: looking("D:/a") });
    await pass();
    for (let seq = 2; seq < 8; seq++) {
      patchView("v1", { info: { ...get().views.v1!.info!, seq } });
      await pass(40);
    }
    await pass(300);
    expect(calls.length).toBeLessThanOrEqual(3);
    await pass(1000);
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it("goes when it is over, in a comparison, and when the user doesn't want it", async () => {
    const show = async () => {
      set({ looking: looking("D:/a") });
      await pass();
      expect(looked()).toBeDefined();
    };
    await show();
    set({ looking: null });
    await pass();
    expect(looked()).toBeUndefined();
    await show();
    set({ settings: { values: { "plugins.show_looking": false } } as never });
    await pass(300);
    expect(looked()).toBeUndefined();
  });

  it("is written with the end of its path", () => {
    expect(endOf("D:\\code\\site\\node_modules")).toBe("…\\site\\node_modules");
    expect(endOf("/home/lenny")).toBe("/home/lenny");
  });
});
