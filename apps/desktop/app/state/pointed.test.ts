// What a plugin marked keeps to its places (state/pointed.ts): new numbers for a folder's items, a
// tree numbered anew, answers that are late, places that are gone or come back.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Kind } from "@/visual/frame";
import type { VisualFrame } from "@/visual/types";

/** the scan: what is at each path, just now */
let tree: Record<string, { id: number; name: string; alloc: number; kind?: string }> = {};
let slow = 0;
const call = vi.fn(async (_m: string, p: { path: string }) => {
  const node = tree[p.path] ?? null;
  if (slow) await new Promise((r) => setTimeout(r, slow));
  if (slow < 0) throw new Error("no answer");
  return { node: node && { kind: "dir", ...node } };
});
vi.mock("@/state/actions", () => ({ call: (m: string, p: { path: string }) => call(m, p) }));

const { AGAIN_MS, FRESH_MS, GONE, lost } = await import("./pointed");
const { get, patchView, resetState, set } = await import("./store");

const places = ["C:\\Temp", "C:\\Users\\lenny\\DXCache", "C:\\cache"];
let seq = 0;
/** A picture with these blocks (their numbers, what is written on them). */
const picture = (generation: number, rows: Record<number, string>): VisualFrame => {
  const keys = Object.keys(rows).map(Number);
  return { info: { seq: ++seq, generation }, count: keys.length, names: keys.map((k) => rows[k]), kind: keys.map(() => Kind.FOLDER), rowOf: (k: number) => keys.indexOf(k) } as unknown as VisualFrame;
};
const show = (f: VisualFrame) => patchView("v1", { frame: f, info: f.info });
const marks = () => get().views.v1!.marks!;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  resetState();
  slow = 0;
  seq = 0;
  tree = { "C:\\Temp": { id: 1, name: "Temp", alloc: 100 }, "C:\\Users\\lenny\\DXCache": { id: 2, name: "DXCache", alloc: 50 }, "C:\\cache": { id: 3, name: "cache", alloc: 20 } };
  const f = picture(1, { 1: "Temp", 2: "DXCache", 3: "cache", 9: "other" });
  set({ views: { v1: { state: { scan_id: "s1" }, frame: f, info: f.info } as never } });
  patchView("v1", { marks: { places, generation: 1, nodes: [1, 2, 3], by: { id: "a", name: "A" }, note: "x" } });
  await wait(1);
  call.mockClear();
});
afterEach(async () => {
  patchView("v1", { marks: undefined });
  await wait(5000);
  vi.useRealTimers();
});

describe("marks of a plugin", () => {
  it("know the names and sizes, and have them again as pictures come, twice a second at most", async () => {
    expect(marks().about).toEqual([{ name: "Temp", size: 100 }, { name: "DXCache", size: 50 }, { name: "cache", size: 20 }]);
    for (let i = 0; i < 20; i++) {
      tree["C:\\Temp"]!.alloc += 10;
      show(picture(1, { 1: "Temp", 2: "DXCache", 3: "cache" }));
      await wait(100);
    }
    await wait(FRESH_MS);
    expect(marks().about![0]).toEqual({ name: "Temp", size: 300 });
    expect(call.mock.calls.length / 3).toBeLessThanOrEqual(1 + 2500 / FRESH_MS);
    // without pictures: nothing is asked
    call.mockClear();
    await wait(10_000);
    expect(call).not.toHaveBeenCalled();
  });

  it("are found again at once where a folder's items have new numbers, and where all of them do", async () => {
    tree["C:\\Users\\lenny\\DXCache"]!.id = 22;
    const f = picture(1, { 1: "Temp", 22: "DXCache", 3: "cache" });
    show(f);
    expect(lost(f, marks())).toBe(true);
    await wait(0);
    expect(marks()).toMatchObject({ generation: 1, nodes: [1, 22, 3] });
    expect(lost(f, marks())).toBe(false);
    // the numbers mean other things in the next numbering
    Object.assign(tree, { "C:\\Temp": { id: 3, name: "Temp", alloc: 1 }, "C:\\Users\\lenny\\DXCache": { id: 1, name: "DXCache", alloc: 1 }, "C:\\cache": { id: 2, name: "cache", alloc: 1 } });
    show(picture(2, { 1: "DXCache", 2: "cache", 3: "Temp" }));
    await wait(0);
    expect(marks()).toMatchObject({ generation: 2, nodes: [3, 1, 2] });
    expect(marks().places).toBe(places); // they are the same marks
  });

  it("wait for the picture when the tree is ahead of it", async () => {
    // asked for with a picture of the old numbering on the screen: 1 is something else there
    Object.assign(tree, { "C:\\Temp": { id: 9, name: "Temp", alloc: 1 }, "C:\\Users\\lenny\\DXCache": { id: 1, name: "DXCache", alloc: 1 } });
    const old = picture(1, { 1: "Temp", 2: "DXCache", 9: "other" }); // (3 isn't in it: that is why it is asked)
    show(old);
    await wait(0);
    expect(marks().nodes.slice(0, 2)).toEqual([1, 2]);
    show(picture(2, { 9: "Temp", 1: "DXCache", 3: "cache" }));
    await wait(0);
    expect(marks()).toMatchObject({ generation: 2, nodes: [9, 1, 3] });
  });

  it("lose the one whose place is gone, asked twice, and have it back when it is there again", async () => {
    const { "C:\\cache": cache, ...rest } = tree;
    tree = rest;
    const f = picture(1, { 1: "Temp", 2: "DXCache" });
    show(f);
    await wait(0);
    expect([marks().nodes, lost(f, marks())]).toEqual([[1, 2, 3], true]); // (perhaps it is only being saved anew)
    await wait(AGAIN_MS);
    expect([marks().nodes, lost(f, marks())]).toEqual([[1, 2, GONE], false]);
    expect(marks().about![2]).toBeNull();
    tree = { ...tree, "C:\\cache": { ...cache!, id: 33 } };
    show(picture(1, { 1: "Temp", 2: "DXCache", 33: "cache" }));
    await wait(FRESH_MS);
    expect(marks().nodes).toEqual([1, 2, 33]);
  });

  it("know which of them only has no block in the picture", async () => {
    const f = picture(1, { 1: "Temp", 2: "DXCache" });
    show(f); // too small now
    await wait(0);
    expect([marks().nodes, marks().away, lost(f, marks())]).toEqual([[1, 2, 3], [false, false, true], false]);
    // it has one again, and then another number
    show(picture(1, { 1: "Temp", 2: "DXCache", 3: "cache" }));
    expect(marks().away).toEqual([false, false, false]);
    tree["C:\\cache"]!.id = 34;
    const g = picture(1, { 1: "Temp", 2: "DXCache", 34: "cache" });
    show(g);
    expect(lost(g, marks())).toBe(true);
    await wait(0);
    expect(marks().nodes).toEqual([1, 2, 34]);
  });

  it("stay as they are without an answer, and with one that is always late", async () => {
    slow = -1;
    const f = picture(2, { 5: "Temp", 6: "DXCache", 7: "cache" });
    show(f);
    await wait(2000);
    expect([lost(f, marks()), marks().nodes.includes(GONE)]).toEqual([true, false]);
    slow = 80;
    for (let n = 3; n < 40; n++) {
      places.forEach((p, i) => (tree[p]!.id = 10 * n + i));
      const g = picture(n, { [10 * n]: "Temp", [10 * n + 1]: "DXCache", [10 * n + 2]: "cache" });
      show(g);
      await wait(50);
      expect(marks().nodes.includes(GONE) || marks().away!.includes(true)).toBe(false);
      expect(marks().about!.map((a) => a!.name)).toEqual(["Temp", "DXCache", "cache"]);
    }
    await wait(500);
    expect(marks()).toMatchObject({ generation: 39, nodes: [390, 391, 392] });
  });

  it("are let go of with the marks", async () => {
    patchView("v1", { marks: undefined });
    call.mockClear();
    show(picture(2, { 5: "Temp" }));
    await wait(5000);
    expect(call).not.toHaveBeenCalled();
  });
});
