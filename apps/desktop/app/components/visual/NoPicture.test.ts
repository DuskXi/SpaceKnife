// @vitest-environment happy-dom
// Without WebGL2 (Linux without a graphics card), with a context that is gone for good or a driver
// that doesn't take a program: the host says so in the picture's place, for every visualization, and
// the rest goes on. The host, the components and their renderers are the real ones; the canvases'
// contexts are stand-ins.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { SkApi } from "@/shared/api";
import { get, resetState, set, type ViewData } from "@/state/store";
import "@/visual/builtins";
import { BACK_WITHIN_MS, GlError } from "@/visual/glContext";
import { polarScene, rectScene } from "@/visual/testing/fixtures";
import { type Losable, losable } from "@/visual/testing/losable";
import type { VisualFrame } from "@/visual/types";

const calls = vi.hoisted(() => ({ viewCall: vi.fn(async () => undefined), setViewSettings: vi.fn(async () => undefined), call: vi.fn(async () => ({ node: null })) }));
vi.mock("@/state/actions", () => calls);

import Host from "./Host.vue";

const VIEW = "view-1";
const FRAMES: Record<string, () => VisualFrame> = {
  treemap: () => rectScene({ info: { visual: "treemap" } }).frame,
  flame: () => rectScene({ layout: "flame.v1", info: { visual: "flame" } }).frame,
  flame_polar: () => polarScene({ info: { visual: "flame_polar" } }).frame,
};

function putView(frame: VisualFrame, patch: Partial<ViewData> = {}): void {
  const view = { state: { scan_id: "s1", color_mode: "class", visual: frame.info.visual, zoom_key: null }, info: null, frame, filter: null, parse: null, filterText: "", ...patch } as unknown as ViewData;
  set({ views: { ...get().views, [VIEW]: view } });
}

/** What the graphics do: per canvas whether it gets a context, and what becomes of that; per program
 *  whether it is taken. */
let gives: (canvas: HTMLCanvasElement) => boolean;
let becomes: (canvas: HTMLCanvasElement, c: Losable) => void;
let takes: (shader: string) => boolean;
const SAYS = "Could not create a WebGL context, VENDOR = 0xffff";

function context(): Losable {
  let source = "";
  return losable({
    shaderSource: (_s: unknown, text: string) => (source = text),
    getProgramParameter: () => takes(source),
    getProgramInfoLog: () => "0:1: not supported",
  });
}

const text2d = new Proxy({}, { get: (_t, k) => (k === "measureText" ? () => ({ width: 10 }) : () => ({ addColorStop: () => undefined })), set: () => true });
const made = new WeakMap<HTMLCanvasElement, Losable>();

const said = (host: ReturnType<typeof mount>) => (host.find(".no-picture").exists() ? host.find(".no-picture").text() : null);

describe("a picture that can't be drawn", () => {
  let watched: (() => void) | null = null;
  beforeEach(() => {
    resetState();
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    [gives, takes, becomes] = [() => true, () => true, () => undefined];
    window.sk = { platform: "linux" } as unknown as SkApi;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, kind: string) {
      if (kind !== "webgl2") return text2d as never;
      if (!made.has(this)) {
        if (!gives(this)) return this.dispatchEvent(Object.assign(new Event("webglcontextcreationerror"), { statusMessage: SAYS })), null;
        made.set(this, context());
        becomes(this, made.get(this)!);
      }
      return made.get(this)!.gl as never;
    });
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("Path2D", class {
      moveTo(): void {}
      lineTo(): void {}
      arc(): void {}
      rect(): void {}
      roundRect(): void {}
      closePath(): void {}
    });
    vi.stubGlobal("ResizeObserver", class {
      constructor(f: () => void) {
        watched = f;
      }
      observe(): void {}
      disconnect(): void {}
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(Object.keys(FRAMES))("says so without WebGL2, and why: %s", async (visual) => {
    gives = () => false;
    putView(FRAMES[visual]!());
    const host = mount(Host, { props: { viewId: VIEW } });
    await nextTick();
    const text = said(host);
    expect(text).toContain("这里画不出图");
    expect(text).toContain("WebGL 2");
    expect(text).toContain("虚拟机");
    expect(text).toContain("删除篮");
    expect(text).toContain(SAYS);
    expect(host.find(".no-picture").attributes("role")).toBe("alert");
    host.unmount();
  });

  it("leaves everything else as it is", async () => {
    gives = () => false;
    putView(FRAMES.treemap!());
    const host = mount(Host, { props: { viewId: VIEW }, attachTo: document.body });
    await nextTick();
    // the backend is told the size: its frames go on, which the lists, the legend and the filter live on
    watched!();
    expect(calls.setViewSettings).toHaveBeenCalledWith(VIEW, { viewport: { width: 800, height: 600, dpr: 1 } });
    for (const visual of ["flame", "flame_polar", "treemap"]) {
      putView(FRAMES[visual]!(), { hint: { generation: 1, nodes: [1] } });
      await nextTick();
      expect(said(host)).toContain("这里画不出图");
    }
    // what is said there isn't the picture: nothing is under the pointer, selected or opened
    for (const ev of ["mousemove", "click", "dblclick", "contextmenu"]) await host.find(".no-picture p").trigger(ev, { clientX: 100, clientY: 100 });
    expect(calls.viewCall).not.toHaveBeenCalled();
    expect((host.emitted("hover") ?? []).every(([h]) => h === null)).toBe(true);
    host.unmount();
  });

  it("tries again on a canvas of its own", async () => {
    gives = () => false;
    putView(FRAMES.treemap!());
    const host = mount(Host, { props: { viewId: VIEW } });
    await nextTick();
    const before = host.find("canvas").element;
    const again = async () => {
      await host.find(".no-picture button").trigger("click");
      await nextTick();
      await nextTick();
    };
    expect(said(host)).not.toContain("还是画不出来");
    await again();
    expect(said(host)).toContain("还是画不出来");
    gives = () => true;
    await again();
    expect(said(host)).toBeNull();
    expect(host.find("canvas").element).not.toBe(before);
    host.unmount();
  });

  it("waits for a lost context, says when it doesn't come, and draws when it does after all", async () => {
    putView(FRAMES.treemap!());
    const host = mount(Host, { props: { viewId: VIEW } });
    const canvas = host.find("canvas").element;
    expect(said(host)).toBeNull();
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    vi.advanceTimersByTime(BACK_WITHIN_MS - 1);
    await nextTick();
    expect(said(host)).toBeNull();
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(said(host)).toContain("没有恢复");
    putView(FRAMES.flame!()); // the picture goes on changing meanwhile
    await nextTick();
    expect(said(host)).toContain("没有恢复");
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    await nextTick();
    expect(said(host)).toBeNull();
    host.unmount();
  });

  describe("a context that is lost while the picture is made", () => {
    const picture = (canvas: HTMLCanvasElement) => !canvas.classList.contains("mark-canvas");
    const mounted = async (visual = "treemap") => {
      putView(FRAMES[visual]!());
      const host = mount(Host, { props: { viewId: VIEW } });
      await nextTick();
      const canvas = host.find("canvas").element;
      const c = made.get(canvas)!;
      const back = async () => {
        c.lost = false;
        canvas.dispatchEvent(new Event("webglcontextrestored"));
        await nextTick();
      };
      const pass = async (ms: number) => {
        vi.advanceTimersByTime(ms);
        await nextTick();
      };
      return { host, canvas, c, back, pass, drawn: () => c.done.includes("drawArraysInstanced") };
    };
    /** What the interface would have been taken away for. */
    const mistakes = () => vi.mocked(console.error).mock.calls.filter(([e]) => !(e instanceof GlError));

    it.each(Object.keys(FRAMES))("from the start, and back in time: %s is drawn, and nothing said", async (visual) => {
      becomes = (canvas, c) => (c.lost = picture(canvas));
      const { host, back, pass, drawn } = await mounted(visual);
      expect([said(host), drawn()]).toEqual([null, false]);
      await pass(BACK_WITHIN_MS - 1);
      await back();
      expect([said(host), drawn()]).toEqual([null, true]);
      await pass(9 * BACK_WITHIN_MS);
      expect(said(host)).toBeNull();
      expect(mistakes()).toEqual([]);
      host.unmount();
    });

    // (its event was there before anybody listened, or never comes)
    it.each(Object.keys(FRAMES))("from the start, and not back: it is said in the place of %s, and the rest goes on", async (visual) => {
      becomes = (canvas, c) => (c.lost = picture(canvas));
      const { host, back, pass, drawn } = await mounted(visual);
      await pass(BACK_WITHIN_MS);
      expect(said(host)).toContain("没有恢复");
      watched!();
      expect(calls.setViewSettings).toHaveBeenCalledWith(VIEW, { viewport: { width: 800, height: 600, dpr: 1 } });
      for (const other of Object.keys(FRAMES)) {
        putView(FRAMES[other]!());
        await nextTick();
        expect(said(host)).toContain("没有恢复");
      }
      await back(); // later after all
      expect([said(host), drawn()]).toEqual([null, true]);
      expect(mistakes()).toEqual([]);
      host.unmount();
    });

    it.each(Object.keys(FRAMES))("at any moment: %s", async (visual) => {
      for (let after = 0; ; after++) {
        becomes = (canvas, c) => void (picture(canvas) && (c.after = after));
        const { host, canvas, c, back, drawn } = await mounted(visual);
        if (!c.lost) {
          expect(after).toBeGreaterThan(20);
          host.unmount();
          break;
        }
        canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
        [c.after, c.done] = [Infinity, []];
        await back();
        expect([after, said(host), drawn()]).toEqual([after, null, true]);
        host.unmount();
      }
      expect(mistakes()).toEqual([]);
    });

    it("back, and gone again while everything is made anew: the wait goes on", async () => {
      const { host, canvas, c, pass, drawn } = await mounted();
      const lose = () => {
        c.lost = true;
        canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      };
      lose();
      for (let i = 1; i < 5; i++) {
        await pass(BACK_WITHIN_MS / 5);
        [c.lost, c.after, c.done] = [false, i, []];
        canvas.dispatchEvent(new Event("webglcontextrestored"));
        c.after = Infinity;
        expect([c.lost, drawn()]).toEqual([true, false]);
        lose(); // (told a moment later)
        await nextTick();
        expect(said(host)).toBeNull();
      }
      await pass(BACK_WITHIN_MS / 5);
      expect(said(host)).toContain("没有恢复");
      expect(mistakes()).toEqual([]);
      host.unmount();
    });

    it("nothing to be had just before it goes, which looks like the driver's fault: drawn when it is back", async () => {
      takes = () => false;
      const { host, canvas, c, back, drawn } = await mounted();
      expect(said(host)).toContain("显卡驱动不接受");
      c.lost = true;
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      takes = () => true;
      await back();
      expect([said(host), drawn()]).toEqual([null, true]);
      expect(mistakes()).toEqual([]);
      host.unmount();
    });

    it("the new canvas's too: it is said that it was tried again", async () => {
      becomes = (canvas, c) => (c.lost = picture(canvas));
      const { host, pass } = await mounted();
      await pass(BACK_WITHIN_MS);
      expect(said(host)).not.toContain("还是画不出来");
      await host.find(".no-picture button").trigger("click");
      await nextTick();
      await pass(BACK_WITHIN_MS);
      expect(said(host)).toContain("没有恢复");
      expect(said(host)).toContain("还是画不出来");
      host.unmount();
    });
  });

  it.each([
    ["treemap", "flame_polar"],
    ["flame", "flame_polar"],
    ["flame_polar", "treemap"],
  ])("says when the driver doesn't take the program of %s; %s may be drawn", async (visual, other) => {
    const refused = visual === "flame_polar";
    takes = (shader) => /sector/i.test(shader) !== refused;
    putView(FRAMES[visual]!());
    const host = mount(Host, { props: { viewId: VIEW } });
    await nextTick();
    expect(said(host)).toContain("显卡驱动不接受");
    expect(said(host)).toContain("0:1: not supported");
    putView(FRAMES[other]!());
    await nextTick();
    expect(said(host)).toBeNull();
    host.unmount();
  });

  it("keeps the picture when only what is lit can't be drawn: a line at its foot, no veil", async () => {
    const steps: ((now: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (f: (now: number) => void) => steps.push(f));
    gives = (c) => !c.classList.contains("mark-canvas");
    const frame = FRAMES.treemap!();
    putView(frame);
    const host = mount(Host, { props: { viewId: VIEW } });
    putView(frame, { hint: { generation: frame.info.generation, nodes: [frame.node[1]!] } });
    await nextTick();
    let now = performance.now();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    for (let i = 0; i < 60; i++) {
      now += 16;
      for (const f of steps.splice(0)) f(now);
      await nextTick();
    }
    expect(said(host)).toBeNull();
    expect(host.find(".no-marks").text()).toContain("图照常能用");
    expect(host.findAll(".mark-veil").map((v) => (v.element as HTMLElement).style.visibility)).not.toContain("visible");
    host.unmount();
  });
});
