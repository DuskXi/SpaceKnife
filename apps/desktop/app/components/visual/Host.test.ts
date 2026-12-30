// @vitest-environment happy-dom
// The view host's pointer handling: hit testing through the component's geometry, the hover it
// reports, the calls a click / double click / right click make, hover driven from the store, and the
// handle the shell asks for a row's box. The GL context, the component and the overlays are fakes.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { SkApi } from "@/shared/api";
import { get, resetState, set, type ViewData } from "@/state/store";
import { hosts } from "@/visual/hosts";
import { encodeFrame } from "@/visual/testing/fixtures";
import { treemapGeometry } from "@/visual/treemap/geometry";
import { HIT_NONE, HIT_ROOT, type HoverInfo, type RectFrame, type VisualFrame } from "@/visual/types";

const calls = vi.hoisted(() => ({ viewCall: vi.fn(async () => undefined), setViewSettings: vi.fn(async () => undefined), call: vi.fn(async (_m: string, _p: { path: string }): Promise<unknown> => ({ node: null })) }));
vi.mock("@/state/actions", () => calls);

const under = vi.hoisted(() => ({ underPointer: vi.fn() }));
vi.mock("@/state/under", () => under);

const gl = vi.hoisted(() => ({
  acquireGl: vi.fn(() => ({ gl: { getExtension: () => null }, lost: false, begin: vi.fn(), shared: (_k: string, make: () => unknown) => make(), restored: vi.fn(), release: vi.fn() })),
}));
vi.mock("@/visual/glContext", async (original) => ({ ...(await original<object>()), ...gl }));

vi.mock("@/visual/overlays", () => ({
  breathingRows: () => [],
  trashMarks: () => [],
  flashOf: () => null,
  trashMoves: () => false,
  trailMark: () => null,
  drawBreath: vi.fn(),
  drawFlash: () => false,
  drawTrail: () => [],
  drawTrash: vi.fn(),
}));

// what is lit is drawn by WebGL: here only that it is asked for
const lit = vi.hoisted(() => ({ draw: vi.fn() }));
vi.mock("@/visual/markLayer", async (original) => ({
  ...(await original<object>()),
  MarkLayer: class {
    draw = lit.draw;
    busy = () => false;
    warm(): void {}
    rest(): void {}
    drop(): void {}
  },
}));

// one block at the left half (rows 0), the zoom root's bar along the top, nothing elsewhere
const instance = vi.hoisted(() => ({ setFrame: vi.fn(), hover: vi.fn(() => ({ under: [], over: [] })), draw: vi.fn(() => false), drawLabels: vi.fn(), dispose: vi.fn(), contextRestored: vi.fn() }));
const component = vi.hoisted(() => ({
  layout: "fake.v1",
  hoverPlacement: "beside" as "beside" | "pointer",
  create: vi.fn(() => instance),
  geometry: {
    hitTest: (_f: unknown, x: number, y: number) => (y < 10 ? -2 : x < 50 ? 0 : -1),
    bounds: (_f: unknown, hit: number) => (hit === 0 ? { x: 0, y: 10, w: 50, h: 90 } : hit === -2 ? { x: 0, y: 0, w: 100, h: 10 } : null),
    anchor: () => null,
    filled: () => true,
  },
}));
vi.mock("@/visual/registry", () => ({ componentFor: () => component }));

import Host from "./Host.vue";

const VIEW = "view-1";

function fakeFrame(): VisualFrame {
  return {
    info: { width: 100, height: 100, dpr: 1, seq: 1, visual: "treemap", root: { key: 99, node: 5, kind: 1, tone: 0, branch: 0, size: 10, flags: 0 }, flash: [] },
    layout: "fake.v1",
    count: 1,
    key: Uint32Array.of(7),
    node: Int32Array.of(3),
    kind: Uint8Array.of(0),
    delta: null,
    rowOf: (key: number) => (key === 7 ? 0 : -1),
  } as unknown as VisualFrame;
}

function putView(frame: VisualFrame, patch: Partial<ViewData> = {}): void {
  const view = { state: { scan_id: "s1", color_mode: "class", visual: "treemap", zoom_key: null }, info: null, frame, filter: null, parse: null, filterText: "", ...patch } as unknown as ViewData;
  set({ views: { ...get().views, [VIEW]: view } });
}

const at = (x: number, y: number) => ({ clientX: x, clientY: y });

describe("Host", () => {
  beforeEach(() => {
    resetState();
    vi.clearAllMocks();
    window.sk = { platform: "win32" } as unknown as SkApi;
    // happy-dom lays nothing out and has no canvas: a 100 × 100 picture at the origin, a 2D context that draws nothing
    vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    const ctx2d = new Proxy({}, { get: () => () => undefined });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx2d as never);
    vi.stubGlobal("requestAnimationFrame", () => 0);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("hands the frame to a new component instance", () => {
    const frame = fakeFrame();
    putView(frame);
    const host = mount(Host, { props: { viewId: VIEW } });
    expect(component.create).toHaveBeenCalledTimes(1);
    expect(instance.setFrame).toHaveBeenCalledWith(frame, expect.objectContaining({ colorMode: "class" }));
    host.unmount();
    expect(instance.dispose).toHaveBeenCalled();
  });

  it("hit tests the pointer and reports the hover once per target", async () => {
    putView(fakeFrame());
    const host = mount(Host, { props: { viewId: VIEW } });
    const el = host.find(".treemap");
    // a new frame under no pointer: no hover
    expect(host.emitted("hover")).toEqual([[null]]);
    await el.trigger("mousemove", at(20, 50));
    expect(instance.hover).toHaveBeenLastCalledWith(0);
    const hovers = host.emitted("hover") as [HoverInfo | null][];
    expect(hovers).toHaveLength(2);
    expect(hovers[1]![0]).toMatchObject({ viewId: VIEW, target: 0, avoid: { x: 0, y: 10, w: 50, h: 90 }, pointer: { x: 20, y: 50 }, placement: "beside" });
    // the same block: a card beside it stays where it is
    await el.trigger("mousemove", at(30, 60));
    expect(host.emitted("hover")).toHaveLength(2);
    // the zoom root's bar, then nothing
    await el.trigger("mousemove", at(30, 5));
    expect((host.emitted("hover")!.at(-1) as [HoverInfo])[0].target).toBe(HIT_ROOT);
    await el.trigger("mousemove", at(80, 50));
    expect(host.emitted("hover")!.at(-1)).toEqual([null]);
    expect(instance.hover).toHaveBeenLastCalledWith(HIT_NONE);
    await el.trigger("mousemove", at(20, 50));
    await el.trigger("mouseleave");
    expect(host.emitted("hover")!.at(-1)).toEqual([null]);
    host.unmount();
  });

  it("follows the pointer inside a row when the card does", async () => {
    component.hoverPlacement = "pointer";
    try {
      putView(fakeFrame());
      const host = mount(Host, { props: { viewId: VIEW } });
      await host.find(".treemap").trigger("mousemove", at(20, 50));
      await host.find(".treemap").trigger("mousemove", at(25, 55));
      const hovers = (host.emitted("hover") as [HoverInfo][]).slice(1);
      expect(hovers.map((h) => h[0].pointer)).toEqual([
        { x: 20, y: 50 },
        { x: 25, y: 55 },
      ]);
      host.unmount();
    } finally {
      component.hoverPlacement = "beside";
    }
  });

  it("selects, zooms and opens the menu of what is under the pointer", async () => {
    const frame = fakeFrame();
    putView(frame);
    const host = mount(Host, { props: { viewId: VIEW } });
    const el = host.find(".treemap");
    await el.trigger("click", at(20, 50));
    expect(calls.viewCall).toHaveBeenLastCalledWith(VIEW, "view.select", { key: 7 });
    await el.trigger("click", at(20, 5));
    expect(calls.viewCall).toHaveBeenLastCalledWith(VIEW, "view.select", { key: null });
    await el.trigger("dblclick", at(20, 50));
    expect(calls.viewCall).toHaveBeenLastCalledWith(VIEW, "view.zoom", { key: 7 });
    await el.trigger("dblclick", at(20, 5));
    expect(calls.viewCall).toHaveBeenLastCalledWith(VIEW, "view.up");
    await el.trigger("contextmenu", at(20, 50));
    const menu = host.emitted("menu")!;
    expect(menu).toHaveLength(1);
    expect(menu[0]![0]).toBe(0);
    expect(menu[0]![1]).toBe(frame);
    // empty space has no menu
    await el.trigger("contextmenu", at(80, 50));
    expect(host.emitted("menu")).toHaveLength(1);
    host.unmount();
  });

  it("tells the lists what the pointer is on, and lets go of it with the picture", async () => {
    const frame = fakeFrame();
    putView(frame);
    const host = mount(Host, { props: { viewId: VIEW } });
    await host.find(".treemap").trigger("mousemove", at(20, 50));
    expect(under.underPointer).toHaveBeenLastCalledWith(VIEW, frame, 0);
    await host.find(".treemap").trigger("mousemove", at(80, 50));
    expect(under.underPointer).toHaveBeenLastCalledWith(VIEW, frame, HIT_NONE);
    await host.setProps({ viewId: "view-2" });
    expect(under.underPointer).toHaveBeenCalledWith(VIEW, null, HIT_NONE);
    host.unmount();
    expect(under.underPointer).toHaveBeenLastCalledWith("view-2", null, HIT_NONE);
  });

  it("keeps the block under a still pointer lit, with its card, through new pictures", async () => {
    putView(fakeFrame());
    const host = mount(Host, { props: { viewId: VIEW } });
    await host.find(".treemap").trigger("mousemove", at(20, 50));
    expect(instance.hover).toHaveBeenLastCalledWith(0);
    for (let i = 0; i < 3; i++) {
      instance.hover.mockClear();
      putView(fakeFrame()); // a file change redraws the view: the hover key stays null
      await nextTick();
      expect(instance.hover).toHaveBeenLastCalledWith(0);
      expect((host.emitted("hover")!.at(-1) as [HoverInfo])[0]).toMatchObject({ target: 0, pointer: { x: 20, y: 50 } });
    }
    host.unmount();
  });

  it("shows what a plugin marked with its words, and lets go of it", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const was = component.geometry;
    component.geometry = treemapGeometry as never;
    try {
      const f = encodeFrame<RectFrame>("drawlist.v1", [{ key: 7, node: 7, parent: -1, kind: 0, depth: 1, geo: [400, 200, 200, 100], size: 1n }], { width: 1000, height: 600, generation: 1 }).frame;
      const marks = { places: ["C:\\a"], generation: 1, nodes: [7], by: { id: "a", name: "A" }, note: "看这里" };
      set({ settings: { values: { "appearance.reduce_motion": "on" } } as never });
      putView(f, { marks });
      const host = mount(Host, { props: { viewId: VIEW } });
      await nextTick();
      await nextTick();
      const layer = () => host.find<HTMLElement>(".mark-layer");
      const seen = () => host.find<HTMLElement>(".mark-canvas").element.style.opacity;
      expect(layer().text()).toContain("看这里");
      expect(layer().element.style.opacity).toBe("1"); // there at once under 「减少动画」, with the marks
      expect([seen(), lit.draw.mock.calls.length]).toEqual(["1", 1]);
      expect(get().views[VIEW]!.noted).toBe(true);
      // another numbering of the tree: it stays where it was till it is known what it is now
      putView({ ...f, info: { ...f.info, generation: 2, seq: 2 } } as VisualFrame, { marks });
      await nextTick();
      expect([seen(), layer().text().includes("看这里")]).toEqual(["1", true]);
      // others, which this picture doesn't have: these don't stay for them
      putView({ ...f, info: { ...f.info, generation: 2, seq: 3 } } as VisualFrame, { marks: { ...marks, places: ["C:\\b"], generation: 3 } });
      await nextTick();
      expect([seen(), get().views[VIEW]!.noted]).toEqual(["0", false]);
      putView(f, { marks });
      await nextTick();
      expect(seen()).toBe("1");
      putView(f, {});
      await nextTick();
      await nextTick();
      expect([seen(), layer().exists()]).toEqual(["0", false]);
      // lit from a chart: no words, no numbers
      putView(f, { hint: { generation: 1, nodes: [7] } });
      await nextTick();
      expect([seen(), layer().exists()]).toEqual(["1", false]);
      host.unmount();
    } finally {
      component.geometry = was;
    }
  });

  it("keeps what is lit while the disk is written to: a new picture, a new numbering every moment, answers late", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const was = component.geometry;
    component.geometry = treemapGeometry as never;
    try {
      // the keys are other ones in every numbering; the last block grows
      const picture = (n: number) => {
        const block = (key: number, geo: [number, number, number, number]) => ({ key: 100 * n + key, node: 100 * n + key, parent: -1, kind: 0, depth: 1, geo, size: 1n });
        return encodeFrame<RectFrame>("drawlist.v1", [block(1, [0, 0, 300, 600]), block(2, [302, 0, 300, 600]), block(3, [604, 0, 100 + n, 600])], { width: 1000, height: 600, generation: n, seq: n }).frame;
      };
      const hint = (n: number) => ({ generation: n, nodes: [100 * n + 2], color: "#E07A1F" });
      set({ settings: { values: { "appearance.reduce_motion": "on" } } as never });
      lit.draw.mockClear();
      putView(picture(1), { hint: hint(1) });
      const host = mount(Host, { props: { viewId: VIEW } });
      await nextTick();
      const seen: string[] = [];
      const canvas = host.find<HTMLElement>(".mark-canvas").element;
      let shade = canvas.style.opacity;
      Object.defineProperty(canvas, "style", { value: new Proxy({} as Record<string, string>, { set: (_t, k, v: string) => (k === "opacity" && seen.push((shade = v)), true) }) });
      expect(shade).toBe("1");
      for (let n = 2; n < 40; n++) {
        const last = get().views[VIEW]!.hint!;
        putView(picture(n), { hint: last }); // the picture is there, the answer for it isn't
        await nextTick();
        expect(shade).toBe("1");
        // the labels: only the second block's is at full strength, in the rows of this picture
        const of = instance.draw.mock.calls.at(-1) as unknown as [{ shade: (row: number) => number }];
        expect([0, 1, 2].map((r) => of[0].shade(r) === 1)).toEqual([false, true, false]);
        if (n % 3 === 0) putView(get().views[VIEW]!.frame!, { hint: hint(n - 1) }); // it is late: for the one before
        if (n % 5 === 0) putView(get().views[VIEW]!.frame!, { hint: hint(n) });
        await nextTick();
        expect(shade).toBe("1");
      }
      expect(seen).toEqual([]); // not once touched
      expect(lit.draw).toHaveBeenCalledTimes(1); // it is where it was
      // a folder is read again: new numbers for what is in it, not for the tree
      const again = encodeFrame<RectFrame>("drawlist.v1", [1, 2, 3].map((k) => ({ key: 9000 + k, node: 9000 + k, parent: -1, kind: 0, depth: 1, geo: [[0, 0, 300, 600], [302, 0, 300, 600], [604, 0, 140, 600]][k - 1] as [number, number, number, number], size: 1n })), { width: 1000, height: 600, generation: 39, seq: 40 }).frame;
      putView(picture(39), { hint: hint(39) });
      await nextTick();
      putView(again, { hint: get().views[VIEW]!.hint! });
      await nextTick();
      expect(shade).toBe("1");
      putView(again, { hint: { generation: 39, nodes: [9002], color: "#E07A1F" } });
      await nextTick();
      expect([shade, seen, lit.draw.mock.calls.length]).toEqual(["1", [], 1]);
      // the next answer: it isn't there any more
      const f = picture(40);
      putView(f, { hint: { generation: 40, nodes: [] } });
      await nextTick();
      expect([shade, seen]).toEqual(["0", ["0"]]);
      host.unmount();
    } finally {
      component.geometry = was;
    }
  });

  it("keeps what a plugin marked, its numbers and its note while the disk is written to, for as long as it takes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(90);
    const was = component.geometry;
    component.geometry = treemapGeometry as never;
    try {
      const names = ["Temp", "DXCache", "cache", "other"];
      const places = ["C:\\Temp", "C:\\DXCache", "C:\\cache"];
      let grown = 0;
      /** odd ones: the tree numbered anew; even ones: only what is in the folder */
      const picture = (n: number, there = [0, 1, 2, 3]) => {
        const geo: [number, number, number, number][] = [[0, 0, 200, 300], [202, 0, 200 + grown, 300], [0, 302, 200, 290], [604, 302, 390, 290]];
        return encodeFrame<RectFrame>("drawlist.v1", there.map((i) => ({ key: 100 * n + i, node: 100 * n + i, parent: -1, kind: 1, depth: 1, geo: geo[i]!, size: 1n, name: names[i]! })), { width: 1000, height: 600, generation: Math.ceil(n / 2), seq: n }).frame;
      };
      // the scan answers with the numbers of now; the answer takes a while
      let n = 1;
      let late = 0;
      let gone = "";
      const answers: (() => void)[] = [];
      calls.call.mockImplementation((_m, { path }) => {
        const i = places.indexOf(path);
        const node = path === gone ? null : { id: 100 * n + i, name: names[i], alloc: (1 + grown) * 1024, kind: "dir" };
        return new Promise((ok) => (late ? answers.push(() => ok({ node })) : ok({ node })));
      });
      const settle = async () => {
        for (let i = 0; i < 12; i++) (await Promise.resolve(), await nextTick());
      };
      const next = async (there?: number[]) => {
        const { marks, hint, noted } = get().views[VIEW]!;
        n++;
        putView(picture(n, there), { marks, hint, noted });
        await nextTick();
      };
      set({ settings: { values: { "appearance.reduce_motion": "on" } } as never });
      lit.draw.mockClear();
      putView(picture(1), { marks: { places, generation: 1, nodes: [100, 101, 102], by: { id: "a", name: "A" }, note: "看这里" } });
      const host = mount(Host, { props: { viewId: VIEW } });
      await settle();
      const canvas = host.find<HTMLElement>(".mark-canvas").element;
      const seen: string[] = [];
      let shade = canvas.style.opacity;
      Object.defineProperty(canvas, "style", { value: new Proxy({} as Record<string, string>, { set: (_t, k, v: string) => (k === "opacity" && seen.push((shade = v)), true) }) });
      const numbers = () => host.findAll<HTMLElement>(".mark-no").map((x) => `${x.text()} ${x.element.style.left} ${x.element.style.top}`);
      const note = () => host.find<HTMLElement>(".mark-note");
      const place = () => [note().element.style.left, note().element.style.top];
      const [numbered, placed, said] = [numbers(), place(), note().text()];
      expect([shade, numbered.length, lit.draw.mock.calls.length, said.includes("Temp1.0 KB")]).toEqual(["1", 3, 1, true]);
      // 38 pictures with other numbers; every answer is one picture late, so none is of any use
      late = 1;
      while (n < 39) {
        await next();
        answers.splice(0, answers.length - 3).forEach((a) => a());
        await settle();
        await vi.advanceTimersByTimeAsync(90);
        expect([shade, numbers(), place()]).toEqual(["1", numbered, placed]);
        const of = instance.draw.mock.calls.at(-1) as unknown as [{ shade: (row: number) => number }];
        expect([0, 1, 2, 3].map((r) => of[0].shade(r) === 1)).toEqual([true, true, true, false]);
      }
      expect([seen, lit.draw.mock.calls.length]).toEqual([[], 1]);
      // on time: found again, where they were
      late = 0;
      answers.splice(0).forEach((a) => a());
      await settle();
      await next();
      await settle();
      expect(get().views[VIEW]!.marks!.nodes).toEqual([4000, 4001, 4002]);
      expect([seen, lit.draw.mock.calls.length, numbers(), place(), note().text()]).toEqual([[], 1, numbered, placed, said]);
      // one grows: drawn there once, its size said anew, nothing goes out
      grown = 20;
      await next();
      await vi.advanceTimersByTimeAsync(600);
      await settle();
      expect([seen, lit.draw.mock.calls.length, place()]).toEqual([[], 2, placed]);
      expect(note().text()).toContain("21.0 KB");
      // a row of a chart is pointed at as well: neither goes out with the next pictures
      putView(get().views[VIEW]!.frame!, { ...get().views[VIEW]!, hint: { generation: Math.ceil(n / 2), nodes: [100 * n + 3], color: "#E07A1F" } });
      await nextTick();
      expect(lit.draw.mock.calls.length).toBe(3);
      for (let i = 0; i < 10; i++) {
        await next();
        await settle();
        putView(get().views[VIEW]!.frame!, { ...get().views[VIEW]!, hint: { generation: Math.ceil(n / 2), nodes: [100 * n + 3], color: "#E07A1F" } });
        await nextTick();
        const of = instance.draw.mock.calls.at(-1) as unknown as [{ shade: (row: number) => number }];
        expect([shade, [0, 1, 2, 3].every((r) => of[0].shade(r) === 1)]).toEqual(["1", true]);
      }
      expect([seen.every((x) => x === "1"), lit.draw.mock.calls.length, place()]).toEqual([true, 3, placed]);
      putView(get().views[VIEW]!.frame!, { ...get().views[VIEW]!, hint: undefined });
      await vi.advanceTimersByTimeAsync(200);
      // one of the places is gone: only its mark goes, the others keep their numbers
      gone = "C:\\DXCache";
      await next([0, 2, 3]);
      await settle();
      expect(numbers()).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(400);
      await settle();
      expect([shade, numbers().map((x) => x[0])]).toEqual(["1", ["1", "3"]]);
      expect(note().findAll("li").map((x) => x.text().slice(0, 5))).toEqual(["1Temp", "3cach"]);
      expect(seen.every((x) => x === "1")).toBe(true);
      host.unmount();
    } finally {
      component.geometry = was;
      calls.call.mockImplementation(async () => ({ node: null }));
      vi.useRealTimers();
    }
  });

  it("says in the corner what is in a block without room for it, and not over that block", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const ctx = new Proxy({}, { get: (_t, k) => (k === "measureText" ? (s: string) => ({ width: s.length * 6 }) : () => undefined), set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    const was = component.geometry;
    component.geometry = treemapGeometry as never;
    try {
      const block = (key: number, geo: [number, number, number, number]) => ({ key, node: key, parent: -1, kind: 2, depth: 1, geo, size: 1n, name: `d${key}` });
      const f = encodeFrame<RectFrame>("drawlist.v1", [block(7, [0, 560, 60, 40]), block(8, [200, 0, 400, 300])], { width: 1000, height: 600, generation: 1 }).frame;
      const inside = [{ node: 7, part: 0.3, label: "<b>a</b>.bin · 1 GB" }, { node: 8, part: 0.2, label: "b.bin · 2 GB" }];
      putView(f, { hint: { generation: 1, nodes: [], inside, by: "AI", says: "插件「AI」指着的一共 3 GB" } });
      const host = mount(Host, { props: { viewId: VIEW } });
      await nextTick();
      await nextTick();
      const corner = () => host.find<HTMLElement>(".mark-from");
      const plain = () => corner().findAll("span").map((x) => [x.classes()[0], x.text().replace(/[\u2068\u2069]/g, "")]);
      expect(plain()).toEqual([["sr-only", "里面：b.bin · 2 GB"], ["mark-what", "d7 里面：<b>a</b>.bin · 1 GB"]]); // the other one stands in its block
      expect(corner().text()).toContain("插件「AI」指着的一共 3 GB");
      expect([corner().element.style.left, corner().element.style.right]).toEqual(["auto", "8px"]);
      // nothing to find in this picture: said as well
      putView(f, { hint: { generation: 1, nodes: [], by: "AI", says: "插件「AI」指着的不在这次扫描里" } });
      await nextTick();
      await nextTick();
      expect(corner().text()).toBe("插件「AI」指着的不在这次扫描里");
      expect(corner().element.style.left).toBe("8px");
      putView(f, {});
      await nextTick();
      expect(corner().exists()).toBe(false);
      host.unmount();
    } finally {
      component.geometry = was;
    }
  });

  it("answers where a row is while mounted", async () => {
    putView(fakeFrame());
    const host = mount(Host, { props: { viewId: VIEW } });
    await nextTick();
    const handle = hosts.get(VIEW)!;
    expect(handle.element.classList.contains("treemap")).toBe(true);
    expect(handle.boundsCss(0)).toEqual({ x: 0, y: 10, w: 50, h: 90 });
    expect(handle.boundsCss(HIT_NONE)).toBeNull();
    // beside a block: near its top
    expect(handle.menuAnchor(0)).toMatchObject({ x: 25, y: 34 });
    host.unmount();
    expect(hosts.has(VIEW)).toBe(false);
  });
});
