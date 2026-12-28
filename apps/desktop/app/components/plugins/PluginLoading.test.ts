// @vitest-environment happy-dom
// While a plugin loads, and while it is at work (docs/plugins.md, section 5.7): the program shows it,
// with a way out, and the page is not hidden meanwhile, or the web view would slow it down.

import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { PluginBusy, PluginViewEvent } from "@/protocol/generated";
import { get, resetState, set } from "@/state/store";

const { calls } = vi.hoisted(() => ({ calls: [] as [string, unknown][] }));
vi.mock("@/state/actions", async (original) => ({ ...(await original<object>()), call: vi.fn(async (m: string, p: unknown) => (calls.push([m, p]), {})) }));

import PluginPanel from "./PluginPanel.vue";
import { onPluginView } from "@/state/plugins";

type Placed = [{ x: number; width: number }, boolean];
const shell = { placed: [] as Placed[], focus: [] as boolean[], front: true };
let panel: VueWrapper;
const news = (n: PluginViewEvent["news"], busy: Partial<PluginBusy> | null = n === "busy" ? {} : null) =>
  onPluginView({ view: "v1", plugin: "lenny.a", news: n, detail: "", busy: busy && { text: "看项目", detail: "", done: null, total: null, stop: false, bar: true, ...busy }, looks: [] });
const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await nextTick();
};
const button = (text: string) => panel.findAll("button").find((b) => b.text() === text);

beforeEach(async () => {
  vi.useFakeTimers();
  resetState();
  calls.length = 0;
  document.body.innerHTML = "";
  Object.assign(shell, { placed: [], focus: [], front: true });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const at = this.classList.contains("plugin-place") && !get().plugin?.hidden;
    const [x, y, width, height] = at ? [700, 100, 300, 600] : [0, 0, 0, 0];
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) };
  });
  window.sk = { plugins: { picture: async () => "", place: (at: Placed[0], visible: boolean) => shell.placed.push([at, visible]), focus: (p: boolean) => shell.focus.push(p), inFront: async () => shell.front, open: async () => "v1", close: () => undefined } } as never;
  set({ plugin: { id: "lenny.a", name: "A", icon: "", source: "file", opens: ["right"], at: "right", width: 320, height: 280, view: "", phase: "opening", message: "", hidden: false, advisories: [], loading: true } });
  panel = mount(PluginPanel, { attachTo: document.body });
});
afterEach(() => {
  panel.unmount();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
/** All but a corner of the page is out of the window, as large as it will be, and it is not hidden. */
const aside = () => {
  const [at, visible] = shell.placed.at(-1)!;
  return visible && at.x === window.innerWidth - 4 && at.width === 300;
};

describe("a plugin that loads", () => {
  it("is shown to load from the start, without being hidden, until its page is drawn", async () => {
    expect(panel.find(".plugin-loading").text()).toContain("正在准备网页组件");
    await pass(100);
    expect(get().plugin!.view).toBe("v1");
    expect(panel.find(".plugin-loading").text()).toContain("正在载入页面");
    expect(aside()).toBe(true);
    expect(get().pluginOnTop).toBeFalsy();
    news("ready");
    news("busy", { text: "读对话", done: 1200 });
    await pass(20);
    expect(panel.find(".plugin-loading").text()).toContain("插件说：读对话");
    expect(panel.find(".plugin-loading").text()).toContain("已经 1,200");
    expect(panel.find('[role="progressbar"]').attributes("aria-valuenow")).toBeUndefined();
    news("drawn");
    await pass(50);
    expect(panel.find(".plugin-loading").exists()).toBe(false);
    expect(shell.placed.at(-1)).toEqual([{ x: 700, y: 100, width: 300, height: 600 }, true]);
    expect(get().pluginOnTop).toBe(true);
  });

  it("is not waited for for ever", async () => {
    set((s) => ({ plugin: { ...s.plugin!, waits: true } }));
    await pass(100);
    news("ready");
    news("drawn"); // it has said that it says when
    await pass(4000);
    expect(button("直接显示")).toBeUndefined();
    await pass(2000);
    expect(button("重新打开")).toBeDefined();
    expect(panel.text()).not.toContain("一直没有说好了");
    news("busy");
    await pass(14_000);
    expect(panel.text()).not.toContain("一直没有说好了");
    await pass(1100);
    expect(panel.text()).toContain("一直没有说好了");
    await button("直接显示")!.trigger("click");
    await pass(50);
    expect(aside()).toBe(false);
    // one that says nothing at all of it is shown all the same
    set((s) => ({ plugin: { ...s.plugin!, loading: true, waits: false, phase: "opening" } }));
    news("ready");
    await pass(2100);
    expect(get().plugin!.loading).toBe(false);
  });

  it("says why it ended instead", async () => {
    await pass(100);
    onPluginView({ view: "v1", plugin: "lenny.a", news: "ended", detail: "crashed", busy: null, looks: [] });
    await nextTick();
    expect(panel.find(".plugin-loading").exists()).toBe(false);
    expect(panel.find(".plugin-ended").text()).toContain("它出错停下了");
    await button("重新打开")!.trigger("click");
    expect(panel.find(".plugin-loading").exists()).toBe(true);
  });
});

describe("a plugin at work", () => {
  beforeEach(async () => {
    await pass(100);
    news("ready");
    news("drawn");
    await pass(50);
  });

  it("has a bar over its page, not for a moment only", async () => {
    news("busy", { done: 1, total: 4, detail: "D:/code" });
    await pass(300);
    news("busy");
    onPluginView({ view: "v1", plugin: "lenny.a", news: "busy", detail: "", busy: null, looks: [] });
    await pass(1000);
    expect(panel.find(".plugin-busy").exists()).toBe(false);
    news("busy", { done: 1, total: 4, detail: "D:/code" });
    await pass(420);
    expect(panel.find(".plugin-busy").text()).toContain("1 / 4");
    expect(panel.find('[role="progressbar"]').attributes("aria-valuenow")).toBe("25");
    expect(panel.find(".plugin-loading").exists()).toBe(false);
    onPluginView({ view: "v1", plugin: "lenny.a", news: "busy", detail: "", busy: null, looks: [] });
    await pass(100);
    expect(panel.find(".plugin-busy").exists()).toBe(true); // for a moment more
    await pass(600);
    expect(panel.find(".plugin-busy").exists()).toBe(false);
    news("busy", { bar: false });
    await pass(1000);
    expect(panel.find(".plugin-busy").exists()).toBe(false);
  });

  it("can be stopped, or closed when it doesn't", async () => {
    news("busy", { stop: true });
    await pass(420);
    await button("停下")!.trigger("click");
    expect(calls.at(-1)).toEqual(["plugin.command", { view: "v1", command: "", stop: true }]);
    expect(panel.text()).toContain("正在停…");
    await pass(5100);
    expect(panel.text()).toContain("它还没有停下");
    await button("关闭插件")!.trigger("click");
    expect(get().plugin).toBeNull();
  });

  it("goes on out of sight when it is put away, without the keyboard, and is hidden when it is done", async () => {
    news("busy");
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    set((s) => ({ plugin: { ...s.plugin!, hidden: true } }));
    await pass(50);
    expect(aside()).toBe(true);
    expect(shell.focus).toEqual([false]);
    onPluginView({ view: "v1", plugin: "lenny.a", news: "busy", detail: "", busy: null, looks: [] });
    await pass(50);
    expect(shell.placed.at(-1)![1]).toBe(false);
  });
});
