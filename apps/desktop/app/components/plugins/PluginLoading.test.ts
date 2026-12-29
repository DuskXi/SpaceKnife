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
  localStorage.clear();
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
    news("busy", { text: "读对话", done: 1200, detail: "请到 example.com 下载" });
    await pass(20);
    expect(panel.find(".plugin-progress-detail").text()).toBe("插件说：请到 example.com 下载");
    // Tab gets there, but the keyboard isn't handed to a page that nobody sees
    await panel.find(".plugin-place").trigger("focus");
    expect(shell.focus).not.toContain(true);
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

  it("says it at the foot of its panel, not for a moment only, and keeps the place", async () => {
    const idle = () => onPluginView({ view: "v1", plugin: "lenny.a", news: "busy", detail: "", busy: null, looks: [] });
    const said = () => (panel.find(".plugin-busy .plugin-progress").exists() && panel.find<HTMLElement>(".plugin-busy .plugin-progress").element.style.display !== "none" ? panel.find(".plugin-busy").text() : "");
    news("busy", { done: 1, total: 4, detail: "D:/code" });
    await pass(300);
    idle();
    await pass(1000);
    expect(panel.find(".plugin-busy").exists()).toBe(false);
    news("busy", { done: 1, total: 4, detail: "D:/code" });
    await pass(420);
    expect(said()).toContain("插件说：看项目 · D:/code");
    expect(said()).toContain("1 / 4");
    expect(panel.find('[role="progressbar"]').attributes("aria-valuenow")).toBe("25");
    expect(panel.find(".plugin-loading").exists()).toBe(false);
    // below the page: what is in that stays where it is
    const order = panel.findAll(".plugin-place, .plugin-busy").map((x) => x.classes()[0]);
    expect(order).toEqual(["plugin-place", "plugin-busy"]);
    idle();
    await pass(100);
    expect(said()).toContain("看项目"); // for a moment more
    await pass(600);
    expect([said(), panel.find(".plugin-busy").text()]).toEqual(["", expect.stringContaining("它现在没有在忙")]);
    // the next time it is opened the place is there from the start
    expect(JSON.parse(localStorage.getItem("sk.pluginAt")!)["lenny.a"].foot).toBe(true);
    news("busy", { bar: false });
    await pass(1000);
    expect(said()).toBe("");
  });

  it("is told that it hasn't stopped, whatever it says of itself meanwhile", async () => {
    news("busy", { stop: true });
    await pass(500);
    await button("停下")!.trigger("click");
    expect(panel.text()).toContain("正在停…");
    for (let i = 0; i < 5; i++) {
      news("busy", { stop: i % 2 > 0, done: i });
      if (i === 2) onPluginView({ view: "v1", plugin: "lenny.a", news: "busy", detail: "", busy: null, looks: [] });
      await pass(1000);
    }
    news("busy", { stop: true });
    await pass(500);
    expect(panel.find(".plugin-busy").text()).toContain("它还没有停下");
    expect(button("关闭插件")).toBeDefined();
  });

  it("is read out every few seconds, not ten times in one", async () => {
    const out: string[] = [];
    for (let i = 0; i < 60; i++) {
      news("busy", { text: `第 ${i} 步` });
      await pass(100);
      const now = panel.find(".plugin-busy [role=status]");
      if (now.exists() && now.text() && now.text() !== out.at(-1)) out.push(now.text());
    }
    expect(out.length).toBeLessThanOrEqual(3);
    await pass(3000);
    expect(panel.find(".plugin-busy [role=status]").text()).toContain("第 59 步");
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
