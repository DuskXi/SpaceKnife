// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { answers } = vi.hoisted(() => ({ answers: [] as boolean[][] }));
vi.mock("@/state/plugins", () => ({ answerPlugin: (...a: boolean[]) => void answers.push(a) }));

import type { PluginScanPlace } from "@/protocol/generated";
import { set } from "@/state/store";

import PluginScanDialog from "./PluginScanDialog.vue";

const place = (p: Partial<PluginScanPlace> = {}): PluginScanPlace => ({ path: "G:\\", given: "", kind: "volume", label: "数据", total: 4e12, used: 1e12, place: "local", service: "", server: "", last: null, ...p });
const ask = (places: PluginScanPlace[], more: object = {}) =>
  set({
    plugin: { id: "a", name: "AI 助手", icon: "", source: "official", view: "v", phase: "ready", message: "", hidden: false, opens: ["right"], at: "right", width: 320, height: 280, advisories: [], question: { request: 1, dialog: true, scan: { places, items: null, together: 0, quiet: false, ...more } } },
  });

beforeEach(() => {
  answers.length = 0;
  vi.useFakeTimers();
  vi.stubGlobal("window", Object.assign(window, { sk: { plugins: { focus: () => undefined } } }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  set({ plugin: null });
});

describe("a plugin's large scan", () => {
  it("says who, where and how much, and takes no click at once", async () => {
    const w = mount(PluginScanDialog, { attachTo: document.body }); // there with the window
    ask([place({ last: { at: Date.now() / 1000 - 86400, items: 3_200_000, bytes: 9e11, seconds: 72 } })]);
    await flushPromises();
    expect(w.find("h3").text()).toBe("插件「AI 助手」要扫描 G:\\");
    expect(w.text()).toContain("整块盘「数据」，已用");
    expect(w.text()).toContain("3,200,000 项");
    expect(w.text()).not.toContain("还没有读完");
    ask([place({ kind: "network", label: "", total: null, used: null, place: "cloud", service: "Google Drive" })]);
    await flushPromises();
    expect(w.text()).toContain("云盘 · Google Drive，数据在云端，不在这台电脑里");
    // no button has the keyboard: what was being typed to the plugin answers nothing
    expect(document.activeElement).toBe(w.find("[role=dialog]").element);
    const [no, yes] = w.findAll("button");
    expect(yes!.attributes("disabled")).toBeDefined();
    await yes!.trigger("click");
    expect(answers).toEqual([]);
    vi.advanceTimersByTime(600);
    await flushPromises();
    await w.find("input").setValue(true);
    await yes!.trigger("click");
    await no!.trigger("click");
    await w.find("[role=dialog]").trigger("keydown", { key: "Escape" });
    expect(answers).toEqual([[true, true], [false, false], [false, false]]);
    w.unmount();
  });

  it("says that it stands still, and what was read without asking", async () => {
    ask([place({ path: "/a", kind: "folder", label: "", total: null, used: null }), place({ path: "/home/lenny", given: "/small", kind: "home", label: "", total: null })], { items: 1200, together: 300_500 });
    const w = mount(PluginScanDialog);
    await flushPromises();
    expect(w.text()).toContain("要扫描 2 个地方");
    expect(w.text()).toContain("不知道有多大");
    expect(w.text()).toContain("你的用户文件夹");
    expect(w.text()).toContain("它写的是 /small，指到这里");
    expect(w.text()).toContain("已经读了 1,200 项");
    expect(w.text()).toContain("加起来读了 300,500 项");
    w.unmount();
  });
});
