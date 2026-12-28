// @vitest-environment happy-dom
// What the pointer is on in a plugin's page is lit in the picture (docs/plugins.md, section 5.6):
// only while the pointer is with the plugin, and gone with whatever the user does.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginAskEvent, PluginHover } from "@/protocol/generated";

const { said } = vi.hoisted(() => ({ said: [] as { lit: boolean; blocks: number }[] }));
vi.mock("@/state/actions", () => ({
  call: vi.fn(async (_: string, p: { hovered: { lit: boolean; blocks: number } }) => void said.push(p.hovered)),
}));
vi.mock("@/state/plugins", () => ({ pluginInSight: (s: { plugin: { hidden: boolean } | null }) => !!s.plugin && !s.plugin.hidden }));

import { endHover, hoverForPlugin, noteForHover, pointerAway } from "./pluginHover";
import { get, resetState, set, type ViewData } from "./store";

const view = { info: { generation: 3 }, frame: { count: 3, cls: [1, 1, 0], kind: [0, 1, 0] } } as unknown as ViewData;
const hint = () => get().views.v1!.hint;
async function hover(h: Partial<PluginHover>) {
  await hoverForPlugin({ view: "p", request: 1, hover: { view_id: "v1", generation: 3, nodes: [], inside: [], class_id: "", color: "", ...h } } as PluginAskEvent, "A");
  return said.at(-1);
}
const user = (type: string) => noteForHover({ type, isTrusted: true } as Event);

beforeEach(() => {
  vi.useFakeTimers();
  resetState();
  said.length = 0;
  set({ tabs: [{ id: "t", kind: "scan", scanId: "s1", viewIds: ["v1"], focusedPane: 0, title: "x" }], active: "t", views: { v1: view }, plugin: { hidden: false } as never, vocab: { classes: [{ id: "a" }, { id: "video" }] } as never });
  pointerAway();
});
afterEach(() => {
  endHover();
  vi.advanceTimersByTime(5000);
  vi.useRealTimers();
});

describe("what the pointer is on in a plugin", () => {
  it("is lit, and goes out when it leaves", async () => {
    expect(await hover({ nodes: [5], inside: [7], color: "#112233" })).toEqual({ lit: true, blocks: 0 });
    expect(hint()).toEqual({ generation: 3, nodes: [5], inside: [7], color: "#112233", by: "A" });
    expect(await hover({ class_id: "video" })).toEqual({ lit: true, blocks: 1 });
    expect(hint()).toEqual({ cls: "video", node: 0, color: undefined, by: "A" });
    await hover({ view_id: "" });
    expect(hint()).toBeUndefined();
    await hover({ nodes: [5] });
    vi.advanceTimersByTime(10_001); // not heard of any more
    expect(hint()).toBeUndefined();
  });

  it("is not lit while the pointer is in the window, and ends with what the user does there", async () => {
    await hover({ nodes: [5] });
    user("pointermove");
    expect(hint()).toBeUndefined();
    expect(await hover({ nodes: [5] })).toEqual({ lit: false, blocks: 0 });
    pointerAway();
    expect((await hover({ nodes: [5] }))!.lit).toBe(true);
    // a key: the pointer still rests on the plugin, and it must not come back at once
    user("keydown");
    expect(hint()).toBeUndefined();
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
    window.dispatchEvent(new Event("blur")); // the keyboard is with the plugin again
    expect((await hover({ nodes: [5] }))!.lit).toBe(true);
  });

  it("is of the picture on the screen, or nothing", async () => {
    expect((await hover({ nodes: [5], view_id: "v2" }))!.lit).toBe(false);
    expect((await hover({ nodes: [5], generation: 2 }))!.lit).toBe(false);
    set({ plugin: { hidden: true } as never });
    expect((await hover({ nodes: [5] }))!.lit).toBe(false);
    set({ plugin: { hidden: false } as never });
    await hover({ nodes: [5] });
    set({ plugin: null });
    expect(hint()).toBeUndefined();
  });

  it("goes down a list, and does not flicker", async () => {
    for (let n = 1; n <= 8; n++) {
      await hover({ nodes: [n] });
      vi.advanceTimersByTime(80);
      expect(hint()).toMatchObject({ nodes: [n] });
    }
    vi.advanceTimersByTime(2000);
    const seen: unknown[] = [];
    for (let i = 0; i < 20; i++) {
      await hover({ nodes: [100 + (i % 2)] });
      seen.push((hint() as unknown as { nodes: number[] }).nodes[0]);
      vi.advanceTimersByTime(100);
    }
    const changes = seen.filter((x, i) => i && x !== seen[i - 1]).length;
    expect(changes).toBeLessThanOrEqual(12); // of 19: three times each way, then it stands still for a second
    expect(new Set(seen.slice(7, 14)).size).toBe(1);
  });
});
