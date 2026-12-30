// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { answers } = vi.hoisted(() => ({ answers: [] as boolean[] }));
vi.mock("@/state/plugins", () => ({ answerPlugin: (yes: boolean) => void answers.push(yes) }));

import type { ItemFacts, PluginStageItem } from "@/protocol/generated";
import { set } from "@/state/store";

import PluginStageDialog from "./PluginStageDialog.vue";

const now = Date.now() / 1000;
const facts = (f: Partial<ItemFacts>): ItemFacts => ({ files: 12, latest_mtime: now - 400 * 86400, classes: [], personal: false, known: null, as_of: now, ...f });
const item = (path: string, f: Partial<ItemFacts>): PluginStageItem => ({ path, dir: true, alloc: 5e9, facts: facts(f), place: null, hidden: 0 });

beforeEach(() => {
  answers.length = 0;
  vi.useFakeTimers({ now: now * 1000 });
  vi.stubGlobal("window", Object.assign(window, { sk: { plugins: { focus: () => undefined } } }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  set({ plugin: null });
});

describe("what a plugin wants to put into the basket", () => {
  it("says of what day it is, when that isn't today", async () => {
    const w = mount(PluginStageDialog);
    const items = [item("/old", { as_of: now - 20 * 86400 })];
    set({ plugin: { id: "a", name: "A", icon: "", source: "file", view: "v", phase: "ready", message: "", hidden: false, opens: ["right"], at: "right", width: 320, height: 280, advisories: [], question: { request: 1, dialog: true, stage: { items, alloc: 1, folder: "", folder_alloc: 0, there: 0, there_alloc: 0, quiet: false } } } });
    await flushPromises();
    expect(w.findAll("li .warn-text").at(-1)!.text()).toContain("扫描时看到的，现在可能不一样");
    w.unmount();
  });

  it("says what deleting it would do in the cloud", async () => {
    const w = mount(PluginStageDialog);
    const synced = { service: "OneDrive", relation: "inside" as const, free_up: true };
    const items = [{ ...item("C:\\Users\\lenny\\OneDrive\\old", {}), place: { drive: "local" as const, service: "", server: "", synced: [synced], online_files: null } }, item("C:\\old", {})];
    set({ plugin: { id: "a", name: "A", icon: "", source: "file", view: "v", phase: "ready", message: "", hidden: false, opens: ["right"], at: "right", width: 320, height: 280, advisories: [], question: { request: 1, dialog: true, stage: { items: items as PluginStageItem[], alloc: 1, folder: "", folder_alloc: 0, there: 0, there_alloc: 0, quiet: false } } } });
    await flushPromises();
    expect(w.findAll(".place-notes li").map((x) => x.text())).toEqual([expect.stringContaining("1 项由 OneDrive 同步")]);
    w.unmount();
  });

  it("says that folders the user hid go too, and which item they are in", async () => {
    const w = mount(PluginStageDialog);
    const cache = { known: { title: "npm 缓存", reason: "下次会重新下载。", keep: false, care: false, doubtful: false, inside: "" } };
    const items = [item("/a", cache), { ...item("/b", cache), hidden: 2 }, item("/c", cache), item("/d", cache)];
    set({ plugin: { id: "a", name: "A", icon: "", source: "file", view: "v", phase: "ready", message: "", hidden: false, opens: ["right"], at: "right", width: 320, height: 280, advisories: [], question: { request: 1, dialog: true, stage: { items, alloc: 1, folder: "", folder_alloc: 0, there: 0, there_alloc: 0, quiet: false } } } });
    await flushPromises();
    expect(w.findAll(".place-notes li").map((x) => x.text())).toEqual(["1 项里有你在画面中隐藏的文件夹：会一起删掉。"]);
    // not folded with the others of its kind
    const [open, folded] = [w.findAll(".plugin-question-list")[0]!, w.find("details")];
    expect(open.text()).toMatch(/^\/b.*里面有 2 个隐藏的文件夹，会一起删/);
    expect(folded.text()).not.toContain("隐藏");
    expect(folded.findAll("li")).toHaveLength(3);
    w.unmount();
  });

  it("is shown with what the program found out, the doubtful marked", async () => {
    const w = mount(PluginStageDialog, { attachTo: document.body });
    const items = [
      item("C:\\Users\\lenny\\Documents", { personal: true, classes: [{ class_id: "doc", bytes: 3e9, files: 9 }, { class_id: "image", bytes: 2e9, files: 3 }] }),
      item("C:\\old", {}),
      item("C:\\new", { latest_mtime: now - 86400 }),
      item("C:\\npm-cache", { latest_mtime: now, known: { title: "npm 缓存", reason: "下次会重新下载。", keep: false, care: false, doubtful: false, inside: "" } }),
      item("C:\\Windows\\Installer", { known: { title: "安装程序缓存", reason: "删掉以后不能卸载。", keep: true, care: false, doubtful: false, inside: "" } }),
      item("C:\\work\\build", { personal: true, classes: [{ class_id: "doc", bytes: 3e9, files: 9 }], known: { title: "构建输出", reason: "", keep: false, care: false, doubtful: true, inside: "" } }),
    ];
    const ask = { items, alloc: 25e9, folder: "C:\\Users", folder_alloc: 50e9, there: 3, there_alloc: 1e9, quiet: false };
    set({ plugin: { id: "a", name: "AI 助手", icon: "", source: "official", view: "v", phase: "ready", message: "", hidden: false, opens: ["right"], at: "right", width: 320, height: 280, advisories: [], question: { request: 1, dialog: true, stage: ask } } });
    await flushPromises();
    expect(w.find("h3").text()).toMatch(/^插件「AI 助手」要把 6 项放进删除篮（/);
    const rows = w.findAll("li").map((r) => ({ text: r.text(), marked: r.find(".warn-text").exists() }));
    // (the one SpaceKnife knows goes to the others of its kind, folded, at the end)
    // to keep, personal, not what it is called, then what nobody knows; the last changed yesterday
    expect(rows.map((r) => r.marked)).toEqual([true, true, true, false, true, false]);
    expect(rows[0]!.text).toContain("规则说不要删");
    expect(rows[1]!.text).toMatch(/Documents.*12 个文件\s*· 最近改动 .*· 主要是.* 60%、.* 40%/);
    expect(rows[1]!.text).toContain("SpaceKnife 不认得这是什么，说它能删的是插件。");
    expect(rows[2]!.text).toContain("名字像「构建输出」，但里面主要是");
    expect(rows[5]!.text).toContain("按名字和位置看，像是「npm 缓存」");
    expect(w.find("details").attributes("open")).toBeUndefined();
    expect(w.find("details summary").text()).toMatch(/^1 项是「npm 缓存」（/);
    // up front, whatever the order
    expect(w.find("p.warn-text").text()).toBe("其中 1 项，SpaceKnife 的规则说不要删。 其中 3 项 SpaceKnife 不认得。 有 2 项里面文档、图片、视频多。");
    expect(rows[3]!.text).not.toContain("现在可能不一样");
    expect(w.text()).toContain("占这个文件夹的 50%");
    expect(w.text()).toContain("已经有它放的 3 项");
    // no way to be asked no more, in the question itself
    expect(w.findAll("input")).toHaveLength(0);
    vi.advanceTimersByTime(600);
    await flushPromises();
    const [no, yes] = w.findAll("button");
    await yes!.trigger("click");
    await no!.trigger("click");
    expect(answers).toEqual([true, false]);
    w.unmount();
  });
});
