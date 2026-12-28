// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { answers } = vi.hoisted(() => ({ answers: [] as boolean[] }));
vi.mock("@/state/plugins", () => ({ answerPlugin: (yes: boolean) => void answers.push(yes) }));

import type { ItemFacts, PluginStageItem } from "@/protocol/generated";
import { set } from "@/state/store";

import PluginStageDialog from "./PluginStageDialog.vue";

const now = Date.now() / 1000;
const facts = (f: Partial<ItemFacts>): ItemFacts => ({ files: 12, latest_mtime: now - 400 * 86400, classes: [], personal: false, known: null, ...f });
const item = (path: string, f: Partial<ItemFacts>): PluginStageItem => ({ path, dir: true, alloc: 5e9, facts: facts(f) });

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
  it("is shown with what the program found out, the doubtful marked", async () => {
    const w = mount(PluginStageDialog, { attachTo: document.body });
    const items = [
      item("C:\\Users\\lenny\\Documents", { personal: true, classes: [{ class_id: "doc", bytes: 3e9, files: 9 }, { class_id: "image", bytes: 2e9, files: 3 }] }),
      item("C:\\old", {}),
      item("C:\\new", { latest_mtime: now - 86400 }),
      item("C:\\npm-cache", { latest_mtime: now, known: { title: "npm 缓存", reason: "下次会重新下载。", keep: false, inside: "" } }),
      item("C:\\Windows\\Installer", { known: { title: "安装程序缓存", reason: "删掉以后不能卸载。", keep: true, inside: "" } }),
    ];
    const ask = { items, alloc: 25e9, folder: "C:\\Users", folder_alloc: 50e9, there: 3, there_alloc: 1e9, quiet: false };
    set({ plugin: { id: "a", name: "AI 助手", icon: "", source: "official", view: "v", phase: "ready", message: "", hidden: false, advisories: [], question: { request: 1, dialog: true, stage: ask } } });
    await flushPromises();
    expect(w.find("h3").text()).toMatch(/^插件「AI 助手」要把 5 项放进删除篮（/);
    const rows = w.findAll("li").map((r) => ({ text: r.text(), marked: r.find(".warn-text").exists() }));
    expect(rows.map((r) => r.marked)).toEqual([true, false, true, false, true]);
    expect(rows[0]!.text).toMatch(/12 个文件\s*· 最近改动 .*· 主要是.* 60%、.* 40%/);
    expect(rows[0]!.text).toContain("SpaceKnife 不认得这是什么，说它能删的是插件。");
    expect(rows[3]!.text).toContain("SpaceKnife 认得它，是「npm 缓存」");
    expect(rows[4]!.text).toContain("规则说不要删");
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
