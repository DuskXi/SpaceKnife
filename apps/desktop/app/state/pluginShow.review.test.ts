// @vitest-environment happy-dom
// The security review's attacks on `show` (docs/plugins-security-review.md, round 20). Each says what
// should hold.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginShow, PluginShown } from "@/protocol/generated";

const { did } = vi.hoisted(() => ({ did: { calls: [] as unknown[][], answers: [] as PluginShown[], slow: false } }));
vi.mock("@/visual/registry", () => ({ registeredLayouts: () => ["drawlist.v1", "flame.v1"] }));
vi.mock("@/visual/hosts", () => ({ hosts: new Map([["v1", { boundsCss: (row: number) => ({ x: 0, y: 0, w: row === 1 ? 1 : 50, h: 50 }) }]]) }));
vi.mock("@/state/actions", async () => {
  const { get, patchView, set } = await import("./store");
  const state = (id: string, p: object) => patchView(id, { state: { ...get().views[id]!.state, ...p } as never });
  return {
    call: vi.fn(async (m: string, p: { shown: PluginShown }) => void (m === "plugin.answer" && did.answers.push(p.shown))),
    carried: (s: { visual: string; detail: number; color_mode: string }) => ({ visual: s.visual, detail: s.detail, color_mode: s.color_mode }),
    setViewSettings: vi.fn(async (id: string, p: { visual?: string; detail?: number; color_mode?: string }) => (did.calls.push(["set", p]), state(id, p))),
    viewCall: vi.fn(async (id: string, m: string, p: { key?: number } = {}) => {
      did.calls.push([m, p.key]);
      if (m === "view.zoom") state(id, { zoom_node: p.key });
      if (m === "view.home") state(id, { zoom_node: 0 });
      if (m === "view.select" || m === "view.reveal") state(id, { selected: p.key ?? null });
    }),
    editFilter: vi.fn(async (id: string, text: string) => {
      did.calls.push(["filter", text]);
      const bad = text === "((" ? [{ severity: "error" }] : [];
      patchView(id, { filterText: text, filterBy: undefined, parse: { diagnostics: bad } as never, ...(did.slow ? {} : { filter: { text, active: !!text } as never }) });
    }),
    activate: vi.fn((id: string) => set({ active: id })),
    closeTab: vi.fn(async (id: string) => set((s) => ({ tabs: s.tabs.filter((x) => x.id !== id) }))),
    openPluginScan: vi.fn(async (scan: string) => set((s) => ({ tabs: [...s.tabs, { id: `t-${scan}`, kind: "scan" as const, scanId: scan, viewIds: ["v2"], focusedPane: 0, title: scan, plugin: "A" }] }))),
  };
});

import { dismissMoved, noteUser, putBack, showForPlugin, turnToPlugin } from "./pluginShow";
import { get, set, type ViewData } from "./store";

let front = true;
let clock = 1_000_000;
const focus = vi.spyOn(document, "hasFocus");
const view = (scan: string): ViewData =>
  ({
    state: { scan_id: scan, visual: "treemap", detail: 5, color_mode: "class", zoom_node: 0, selected: 9 },
    info: { generation: 3, seq: 1 },
    frame: { info: { seq: 1, generation: 3 }, rowOf: (n: number) => (n > 100 ? -1 : n) },
    filter: null,
    parse: null,
    filterText: "",
    filterSyntax: "skf",
    hoverKey: null,
  }) as never;
const show = async (q: Partial<PluginShow>, p: { hidden?: boolean } = {}): Promise<PluginShown> => {
  const all: PluginShow = { back: false, scan_id: "s1", node: null, zoom: false, generation: 3, marks: [], visual: null, depth: null, colors: null, filter: null, point_at: "", note: "", ...q };
  const ev = { view: "p", plugin: "a", request: 1, what: "show" as const, name: "", path: "", scan_id: "", scan: null, stage: null, hover: null, front: false, show: all };
  await showForPlugin(ev, { name: "A", view: "p", hidden: p.hidden ?? false });
  return did.answers.at(-1)!;
};
const patch = (p: object) => set((s) => ({ views: { ...s.views, v1: { ...s.views.v1!, ...p } as never } }));
const act = (type: string, at = ".picture") => noteUser({ type, isTrusted: true, target: document.querySelector(at) } as unknown as Event);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: (clock += 1_000_000) });
  Object.assign(did, { calls: [], answers: [], slow: false });
  front = true;
  focus.mockReturnValue(false);
  vi.stubGlobal("window", Object.assign(window, { sk: { plugins: { inFront: async () => front } } }));
  document.body.innerHTML = '<div class="toolbar"><i data-point="filter"></i><i data-point="basket"></i></div><div class="app-main"><div class="plugin-moved"><b></b></div><div class="picture"></div><div class="plugin-column"><p></p></div></div>';
  for (const e of document.querySelectorAll("[data-point]")) e.getBoundingClientRect = () => ({ width: 10, height: 10, left: 0, top: 0 }) as DOMRect;
  const tab = (id: string, scanId?: string) => ({ id, kind: scanId ? ("scan" as const) : ("start" as const), scanId, viewIds: scanId ? ["v1"] : [], focusedPane: 0, title: id });
  set({ tabs: [tab("t0"), tab("t1", "s1")], active: "t0", views: { v1: view("s1"), v2: view("s2") }, moved: null, pointing: null, menu: null, paletteOpen: false, visuals: [{ id: "treemap", layout: "drawlist.v1", modes: [], available: true }, { id: "flame", layout: "flame.v1", modes: [], available: true }] as never });
  turnToPlugin();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const real = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** a key pressed while nothing in particular has the keyboard: after a click in the picture, which can't take it */
const key = () => noteUser({ type: "keydown", isTrusted: true, target: document.body } as unknown as Event);
const click = (at: string) => (act("pointerdown", at), act("pointerup", at), act("click", at));

describe("review: the user comes first", () => {
  it("A keys that no control has are the user's, and are held off after a change", async () => {
    focus.mockReturnValue(true);
    await show({ node: 4, zoom: false });
    const held = key();
    vi.advanceTimersByTime(3000);
    key();
    const next = (await show({ depth: 3 })).not_now;
    expect([held, next]).toEqual([true, "theirs"]);
  });

  it("B the way back is a no: the plugin does not change it again at once", async () => {
    await show({ depth: 3 });
    vi.advanceTimersByTime(600);
    focus.mockReturnValue(true);
    click(".plugin-moved b");
    await putBack();
    vi.advanceTimersByTime(1000);
    const next = (await show({ depth: 1 })).not_now;
    expect(next).toBe("theirs");
  });

  it("C another tab chosen in the title bar is the user's doing", async () => {
    document.body.insertAdjacentHTML("afterbegin", '<div class="titlebar"><b></b></div>');
    await show({ depth: 3 });
    vi.advanceTimersByTime(600);
    focus.mockReturnValue(true);
    click(".titlebar b");
    set({ active: "t0" });
    vi.advanceTimersByTime(1000);
    const next = (await show({ depth: 1 })).not_now;
    expect([next, get().active]).toEqual(["theirs", "t0"]);
  });

  it("D the wheel over the picture counts while the keyboard is with the plugin", async () => {
    act("wheel");
    vi.advanceTimersByTime(2000);
    const next = (await show({ depth: 1 })).not_now;
    expect(next).toBe("theirs");
  });

  it("E what the user does while it is being done stops the rest, and is held off", async () => {
    did.slow = true;
    const going = show({ visual: "flame", filter: "*.x", node: 4, zoom: true });
    await real(200);
    vi.advanceTimersByTime(5000);
    const held = act("pointerdown");
    act("pointerup");
    patch({ filter: { text: "*.x", active: true } });
    const r = await going;
    expect(r.not_done).toEqual([{ what: "path", why: "theirs" }]);
    expect(held).toBe(true);
    expect(get().views.v1!.state.zoom_node).toBe(0);
  });

  it("F a press that was held off does not come through as its click", async () => {
    await show({ depth: 3 });
    vi.advanceTimersByTime(450);
    const down = act("pointerdown");
    vi.advanceTimersByTime(100);
    act("pointerup");
    const up = act("click");
    expect([down, up]).toEqual([true, true]);
  });
});

describe("review: it is said, and there is a way back", () => {
  it("G a tab with two scans side by side", async () => {
    set((s) => ({ tabs: s.tabs.map((x) => (x.id === "t1" ? { ...x, compare: { a: 1 } as never } : x)) }));
    const r = await show({ depth: 3 });
    // not gone to at all: it is the user's work
    expect([r.done, r.not_done[0]!.why, get().active, get().moved]).toEqual([[], "comparing", "t0", null]);
  });

  it("H the user's own filter stays when the plugin's can't be read", async () => {
    Object.assign(get().views.v1!, { filterText: "*.tmp", filter: { text: "*.tmp", active: true } });
    set({ active: "t1" });
    await show({ filter: "((" });
    expect(get().views.v1!.filterText).toBe("*.tmp");
  });

  it("I the ring around the basket goes when the plugin says something new", async () => {
    await show({ scan_id: "", point_at: "basket" });
    await show({ scan_id: "", note: "点圈住的图标，再点最下面的按钮" });
    expect(get().pointing).toBeNull();
  });

  it("J nobody can keep the user from the picture", async () => {
    // still, and pressing: nothing moves the pointer between
    let held = 0;
    for (let i = 0; i < 10; i++) {
      await show({ depth: 1 + (i % 2) });
      vi.advanceTimersByTime(100);
      if (act("pointerdown")) held++;
      focus.mockReturnValue(true); // a click takes the keyboard to the window's own page
      act("pointerup");
      vi.advanceTimersByTime(900);
    }
    expect(held).toBeLessThan(2);
  });

  it("K the details column has a button of its own that leads to deleting", async () => {
    document.body.insertAdjacentHTML("beforeend", '<aside data-point="details"></aside>');
    document.querySelector('[data-point="details"]')!.getBoundingClientRect = () => ({ width: 10, height: 10, left: 0, top: 0 }) as DOMRect;
    await show({ scan_id: "", point_at: "details", note: "点最下面红色的那个" });
    expect(get().pointing?.note).toBe("");
  });

  it("L closed line, more changes: back to the user's own, with the tabs it opened", async () => {
    await show({ depth: 3 });
    dismissMoved();
    await show({ scan_id: "s2" });
    await putBack();
    expect([get().views.v1!.state.detail, get().tabs.map((x) => x.id), get().active]).toEqual([5, ["t0", "t1"], "t0"]);
  });

  // round 22
  it("M putting it back holds off a click as any other change does", async () => {
    await show({ node: 4, zoom: true });
    vi.advanceTimersByTime(3000);
    const r = await show({ back: true });
    const held = act("pointerdown");
    act("pointerup");
    console.log("M 插件自己换回来:", r.done.join(","), "｜放大在:", get().views.v1!.state.zoom_node, "｜马上点下去被挡住:", held);
    expect(held).toBe(true);
  });

  it("N what the user does while a tab is being opened keeps them where they are", async () => {
    const { openPluginScan } = await import("@/state/actions");
    vi.mocked(openPluginScan).mockImplementationOnce(async (scan: string) => {
      await real(100); // a large scan: its view takes a while
      set((s) => ({ tabs: [...s.tabs, { id: `t-${scan}`, kind: "scan" as const, scanId: scan, viewIds: ["v2"], focusedPane: 0, title: scan, plugin: "A" }] }));
    });
    const going = show({ scan_id: "s2", visual: "flame" });
    await real(30);
    act("pointerdown");
    act("pointerup");
    const r = await going;
    console.log("N 开标签的时候用户点了一下，之后在:", get().active, "｜图换成:", get().views.v2!.state.visual, "｜做了:", r.done.join(","));
    expect([get().active, get().views.v2!.state.visual]).toEqual(["t0", "treemap"]);
  });

  it("O a user who works with the wheel and the mouse, the keyboard in the plugin, is not moved", async () => {
    // 键盘一直在插件里：每 20 秒滚一下
    let moved = 0;
    for (let i = 0; i < 5; i++) {
      act("wheel");
      vi.advanceTimersByTime(20_000);
      if ((await show({ depth: 1 + (i % 2) })).not_now === "") moved++;
      vi.advanceTimersByTime(600);
    }
    console.log("O 每 20 秒滚一下，五次里被换掉:", moved);
    expect(moved).toBe(0);
  });

  // round 23: a page in a tab of its own has the pointer over it, and what it shows comes up right there
  it("P somebody who goes on clicking fast does not get through", async () => {
    await show({ node: 4, zoom: true });
    const through: number[] = [];
    for (let ms = 150; ms <= 1500; ms += 150) {
      vi.advanceTimersByTime(150);
      if (!click(".picture")) through.push(ms);
    }
    console.log("P 每 150 毫秒点一下，放过去的（毫秒）:", through.join(","));
    expect(through[0] ?? 9999).toBeGreaterThan(1500);
  });
});
