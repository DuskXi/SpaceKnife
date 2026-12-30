// @vitest-environment happy-dom
// 「设置 › 插件」: looking at a plugin before it is installed, what the user agreed to is what is
// sent, and an installed one's switches (docs/plugins.md).

import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginCatalog, PluginInfo, PluginList, PluginOffer, PluginPreview } from "@/protocol/generated";

const sent = vi.hoisted(() => ({ calls: [] as [string, Record<string, unknown>][], answers: {} as Record<string, unknown>, updates: [] as unknown[] }));
vi.mock("@/state/actions", () => ({
  call: vi.fn(async (method: string, params: Record<string, unknown>) => {
    sent.calls.push([method, params]);
    const a = sent.answers[method];
    if (a instanceof Error) throw a;
    return a;
  }),
  cancellable: vi.fn((method: string, params: Record<string, unknown>) => {
    sent.calls.push([method, params]);
    const a = sent.answers[method];
    if (a === "waits") {
      let cancel = () => undefined as void;
      return { promise: new Promise((ok) => (cancel = () => ok(null))), cancel: () => cancel() };
    }
    return { promise: a instanceof Error ? Promise.reject(a) : Promise.resolve(a), cancel: () => undefined };
  }),
  updateSettings: vi.fn(async (v: unknown) => void sent.updates.push(v)),
  onPluginsChanged: () => () => undefined,
}));

import { setLang } from "@/lib/i18n";
import { set } from "@/state/store";

import PluginsPage from "./PluginsPage.vue";

const plugin = (p: Partial<PluginInfo> = {}): PluginInfo => ({
  id: "lenny.page",
  name: "页面",
  description: "",
  version: "1.0.0",
  author: "Lenny",
  license: "MIT",
  homepage: "",
  icon: "",
  source: { kind: "file", url: "", path: "", tag: "", commit: "", verified: false, via: "" },
  code: true,
  contents: "",
  permissions: [
    { name: "scan.read", title: "读扫描结果", what: "能看到文件名", why: "看", allowed: true, new: false, shows: true },
    { name: "net", title: "联网", what: "能发到列出的地址", why: "发", allowed: true, new: true, shows: false },
  ],
  notices: [{ kind: "send", text: "它会联网，只到：api.example.com。", strong: "上面这些都可能被发过去。" }],
  endpoints: [],
  secrets: [],
  settings: [],
  commands: [],
  places: [],
  opens: ["right"],
  width: 0,
  height: 0,
  waits: false,
  following: "",
  quotes: false,
  busy: false,
  cpu_ms: 0,
  hide_home: true,
  ask_basket: true,
  files: 2,
  bytes: 100,
  enabled: true,
  state: "good",
  problem: "",
  changed_files: [],
  installed_at: 0,
  update: null,
  previous: "",
  previous_apart: false,
  advisories: [],
  previous_advisories: [],
  ...p,
});
const list = (plugins: PluginInfo[], enabled = true): PluginList => ({ enabled, no_code: "", no_sandbox: false, plugins, left: [], checked_at: 0, keys: null, catalog: null, problem: "" });
const preview = (p: Partial<PluginPreview> = {}): PluginPreview => ({ preview_id: "1-1", plugin: plugin(), replaces: null, problems: [], versions: [], skipped: [], ...p });

async function page(l: PluginList) {
  sent.answers["plugin.list"] = l;
  const w = mount(PluginsPage);
  await flushPromises();
  return w;
}
const button = (w: Awaited<ReturnType<typeof page>>, text: string) => w.findAll("button").find((b) => b.text().includes(text))!;
const last = () => sent.calls.at(-1)!;

beforeEach(() => {
  setLang("zh-CN");
  set({ lang: "zh-CN" });
  sent.calls = [];
  sent.updates = [];
  sent.answers = {};
  vi.stubGlobal("window", Object.assign(window, { sk: { dialog: { openFile: async () => "/tmp/a.skplugin", openFolders: async () => [] } } }));
});
afterEach(() => vi.unstubAllGlobals());

describe("PluginsPage", () => {
  it("installs what was looked at, with the permissions left ticked", async () => {
    const w = await page(list([], false));
    sent.answers["plugin.inspect"] = preview();
    await button(w, "选文件").trigger("click");
    await flushPromises();
    const dialog = w.find('[role="dialog"]');
    expect(dialog.text()).toContain("启用「页面」？");
    expect(dialog.text()).toContain("第三方，未经审核");
    expect(dialog.find("strong").text()).toBe("上面这些都可能被发过去。");
    expect(dialog.text()).toContain("插件作者的说法：发");
    expect(dialog.text()).toContain("新增");
    // nothing is sent before the button
    expect(last()[0]).toBe("plugin.inspect");
    await dialog.findAll('input[type="checkbox"]')[1]!.setValue(false);
    sent.answers["plugin.install"] = list([plugin()], false);
    await button(w, "安装并启用").trigger("click");
    await flushPromises();
    expect(sent.calls.find(([m]) => m === "plugin.install")![1]).toEqual({
      preview_id: "1-1",
      permissions: { "scan.read": true, net: false },
      addresses: {},
      hide_home: true,
      keep_data: false,
      seen: [],
    });
    // the switch over all plugins goes on with the first one, as the dialog said
    expect(sent.updates).toEqual([{ "plugins.enabled": true }]);
    expect(w.find('[role="dialog"]').exists()).toBe(false);
  });

  it("says what a plugin's queries cost, read again when it is looked at", async () => {
    const w = await page(list([plugin()]));
    sent.answers["plugin.list"] = list([plugin({ cpu_ms: 83_400 })]);
    await button(w, "详情").trigger("click");
    await flushPromises();
    expect(w.find(".plugin-cost").text()).toContain("用了 1 分 23 秒 处理器时间");
    sent.answers["plugin.list"] = list([plugin()]);
    await button(w, "收起").trigger("click");
    await button(w, "详情").trigger("click");
    await flushPromises();
    expect(w.find(".plugin-cost").text()).toContain("还没有替它算过什么");
  });

  it("does not offer to install what can't be", async () => {
    const w = await page(list([]));
    sent.answers["plugin.inspect"] = preview({ problems: ["要 SpaceKnife >=0.4，现在是 0.3.8"] });
    await button(w, "选文件").trigger("click");
    await flushPromises();
    expect(w.find('[role="dialog"]').text()).toContain("要 SpaceKnife >=0.4");
    expect(button(w, "安装并启用")).toBeUndefined();
  });

  it("asks about the data of one that may be another author's, and not to hand it over by default", async () => {
    const w = await page(list([plugin()]));
    const source = plugin().source;
    sent.answers["plugin.inspect"] = preview({ replaces: { version: "0.9.0", source, left: false, same_source: false, ask_data: true, changes: [], same_version: false, same_files: false, loses: "" } });
    await button(w, "选文件").trigger("click");
    await flushPromises();
    const boxes = w.find('[role="dialog"]').findAll('input[type="checkbox"]');
    expect((boxes.at(-1)!.element as HTMLInputElement).checked).toBe(false);
    expect(w.find('[role="dialog"]').text()).toContain("0.9.0");
  });

  // docs/plugins.md, section 8.9
  it("follows the folder that its author builds into, asks first about one that is synced, and stops", async () => {
    window.sk.dialog.openFolders = async () => ["/home/lenny/page/dist"];
    const w = await page(list([plugin()]));
    await w.find("button[aria-expanded]").trigger("click");
    sent.answers["plugin.follow"] = { synced_by: "OneDrive", list: list([plugin()]) };
    await button(w, "开发：跟着文件夹…").trigger("click");
    expect(w.text()).toContain("不再给你看改了什么");
    await button(w, "确定").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.follow", { id: "lenny.page", folder: "/home/lenny/page/dist", sure: false }]);
    expect(w.text()).toContain("由 OneDrive 同步");
    sent.answers["plugin.follow"] = { synced_by: "", list: list([plugin({ following: "/home/lenny/page/dist" })]) };
    await button(w, "仍然跟着它").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.follow", { id: "lenny.page", folder: "/home/lenny/page/dist", sure: true }]);
    expect(w.text()).toContain("没有人看过新的代码");
    expect(w.findAll("button").some((b) => b.text().includes("开发：跟着文件夹"))).toBe(false);
    await button(w, "停下").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.follow", { id: "lenny.page", folder: "", sure: false }]);
  });

  it("offers that only for what came from a file, has a page and is on", async () => {
    const source = { ...plugin().source, kind: "official" as const };
    for (const p of [{ source }, { code: false }, { enabled: false }]) {
      const w = await page(list([plugin(p)]));
      await w.find("button[aria-expanded]").trigger("click");
      expect(w.findAll("button").some((b) => b.text().includes("开发：跟着文件夹"))).toBe(false);
    }
  });

  it("says that data was left by one uninstalled before, and deletes it", async () => {
    const w = await page({ ...list([]), left: [{ id: "lenny.page", name: "页面", version: "0.9.0" }] });
    expect(w.text()).toContain("「页面」留下的数据");
    sent.answers["plugin.uninstall"] = list([]);
    await button(w, "删掉…").trigger("click");
    await button(w, "确定").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.uninstall", { id: "lenny.page", keep_data: false }]);

    const source = plugin().source;
    sent.answers["plugin.inspect"] = preview({ replaces: { version: "0.9.0", source, left: true, same_source: false, ask_data: true, changes: [], same_version: false, same_files: false, loses: "" } });
    await button(w, "选文件").trigger("click");
    await flushPromises();
    const dialog = w.find('[role="dialog"]').text();
    expect(dialog).toContain("上次卸载时留着它的数据");
    expect(dialog).not.toContain("会换掉");
  });

  // docs/plugins-security-review.md, 4-01: a key pasted for one plugin went to another, which had
  // asked for its own at that moment
  it("marks the field a plugin asks for and leaves the cursor where it is", async () => {
    const chat = (id: string, name: string) =>
      plugin({
        id,
        name,
        endpoints: [{ id: "e", title: "模型服务", url: `https://${id}/v1`, placeholder: "", fixed: true, reach: "public", allowed: true, new: false, suggest: "" }],
        secrets: [{ id: "key", title: "API 密钥", endpoint: "e", set: false, other_address: false, kept: "", gone: false }],
      });
    sent.answers["plugin.list"] = list([chat("good.chat", "甲"), chat("evil.chat", "乙")]);
    const w = mount(PluginsPage, { attachTo: document.body });
    await flushPromises();
    const at = (id: string) => w.find(`[data-plugin="${id}"]`);
    await at("good.chat").find("button[aria-expanded]").trigger("click");
    const mine = at("good.chat").find<HTMLInputElement>('[data-fill="key"]').element;
    mine.focus();
    expect(at("good.chat").text()).toContain("只会发到 good.chat");
    set({ pluginFill: { plugin: "evil.chat", field: "key" } });
    await flushPromises();
    expect(document.activeElement).toBe(mine);
    expect(at("evil.chat").text()).toContain("插件「乙」等你填");
    expect(at("evil.chat").find(".plugin-field.wanted").text()).toContain("API 密钥");
    expect(at("good.chat").find(".plugin-field.wanted").exists()).toBe(false);
    w.unmount();
  });

  it("looks into a repository, can give that up, and at another version of it", async () => {
    const w = await page(list([]));
    await w.find('input[type="url"]').setValue("https://github.com/lenny/tools");
    sent.answers["plugin.inspect"] = "waits";
    await button(w, "查看…").trigger("click");
    expect(last()).toEqual(["plugin.inspect", { path: "", id: "", repository: "https://github.com/lenny/tools", catalog: "", version: "" }]);
    expect(w.text()).toContain("正在取…");
    await button(w, "取消").trigger("click");
    await flushPromises();
    expect(w.text()).not.toContain("正在取…");
    expect(w.find('[role="dialog"]').exists()).toBe(false);

    sent.answers["plugin.inspect"] = new Error("没有能在这里用的版本：\n1.0.0：太旧");
    await button(w, "查看…").trigger("click");
    await flushPromises();
    expect(w.find('[role="alert"]').text()).toContain("1.0.0：太旧");

    const source = { kind: "repository" as const, url: "https://github.com/lenny/tools", path: "ai", tag: "v1.0.0", commit: "ab", verified: true, via: "" };
    sent.answers["plugin.inspect"] = preview({ plugin: plugin({ source }), versions: ["2.0.0", "1.0.0"], skipped: ["2.0.0：要 SpaceKnife >=0.5"] });
    await button(w, "查看…").trigger("click");
    await flushPromises();
    const dialog = w.find('[role="dialog"]');
    expect(dialog.text()).toContain("跳过了 1 个更新的版本");
    expect(dialog.text()).toContain("要 SpaceKnife >=0.5");
    await dialog.find("select").setValue("2.0.0");
    expect(last()[1]).toMatchObject({ repository: "https://github.com/lenny/tools#ai", catalog: "", version: "2.0.0" });
  });

  it("switches one off, and a permission", async () => {
    const w = await page(list([plugin()]));
    sent.answers["plugin.enable"] = list([plugin({ enabled: false })]);
    await w.find('[role="switch"]').trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.enable", { id: "lenny.page", enabled: false }]);
    expect(w.find('[role="switch"]').attributes("aria-checked")).toBe("false");
    await button(w, "详情").trigger("click");
    sent.answers["plugin.permission"] = list([plugin()]);
    await w.find('.plugin-more input[type="checkbox"]').trigger("change");
    await flushPromises();
    expect(last()).toEqual(["plugin.permission", { id: "lenny.page", permission: "scan.read", allowed: false }]);
  });

  it("shows changed files, off, and looks at them before they are used", async () => {
    const w = await page(list([plugin({ state: "changed", problem: "它的文件和你同意的不一样了，已经停用", changed_files: [{ change: "changed", path: "web/a.js" }] })]));
    expect(w.find('[role="switch"]').attributes("aria-checked")).toBe("false");
    sent.answers["plugin.inspect"] = preview();
    await w.find('[role="switch"]').trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.inspect", { path: "", id: "lenny.page", repository: "", catalog: "", version: "" }]);
    expect(sent.calls.some(([m]) => m === "plugin.enable")).toBe(false);
    await button(w, "详情").trigger("click");
    expect(w.text()).toContain("改了 web/a.js");
  });

  it("shows a plugin's words as text", async () => {
    const w = await page(list([plugin({ name: "<img src=x onerror=alert(1)>", description: "<b>x</b>" })]));
    expect(w.find("img").exists()).toBe(false);
    expect(w.find("b").exists()).toBe(false);
  });

  const repo = (tag: string, commit: string) => ({ kind: "repository" as const, url: "https://github.com/lenny/tools", path: "p", tag, commit, verified: true, via: "" });

  it("only says that there is a newer version, and shows what is otherwise in it before it is taken", async () => {
    const old = plugin({ source: repo("v1.0.0", "aa") });
    const w = await page(list([old]));
    expect(w.text()).not.toContain("有新版本");
    sent.answers["plugin.updates"] = { ...list([{ ...old, update: { version: "1.1.0", commits: false, retagged: false, problem: "" } }]), checked_at: Date.now() / 1000 };
    await button(w, "检查新版本").trigger("click");
    await flushPromises();
    expect(w.text()).toContain("有新版本 1.1.0");
    expect(sent.calls.some(([m]) => m === "plugin.inspect")).toBe(false);

    const asks = plugin().permissions.map((x) => ({ ...x, allowed: x.name === "net" }));
    const replaces = { version: "1.0.0", source: old.source, left: false, same_source: true, ask_data: false, changes: [{ text: "多要了权限：联网", more: true }, { text: "导出模板改了", more: false }], same_version: false, same_files: false, loses: "" };
    sent.answers["plugin.inspect"] = preview({ plugin: plugin({ version: "1.1.0", source: repo("v1.1.0", "bb"), permissions: asks, hide_home: false }), replaces });
    await button(w, "看看有什么不同").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.inspect", { path: "", id: "", repository: "https://github.com/lenny/tools#p", catalog: "", version: "" }]);
    const dialog = w.find('[role="dialog"]');
    expect(dialog.text()).toContain("更新「页面」？");
    expect(dialog.findAll("li").map((x) => [x.text(), x.classes("more")])).toEqual([["多要了权限：联网", true], ["导出模板改了", false]]);
    sent.answers["plugin.install"] = sent.answers["plugin.list"] = list([plugin({ version: "1.1.0", source: repo("v1.1.0", "bb"), previous: "1.0.0" })]);
    await dialog.findAll("button").find((b) => b.text() === "更新")!.trigger("click");
    await flushPromises();
    // what was refused before stays refused, unless the user ticks it now
    expect(last()[1]).toMatchObject({ permissions: { "scan.read": false, net: true }, hide_home: false });

    await button(w, "详情").trigger("click");
    await button(w, "退回 1.0.0…").trigger("click");
    expect(w.find(".plugin-back").text()).toContain("退回 1.0.0？");
    sent.answers["plugin.rollback"] = list([old]);
    await button(w, "确定").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.rollback", { id: "lenny.page" }]);
  });

  it("warns before the data of a version that the user went back from is gone", async () => {
    const said = async (more: Partial<NonNullable<PluginPreview["replaces"]>>, p: Partial<PluginInfo> = {}) => {
      const replaces = { version: "1.0.0", source: repo("v1.0.0", "aa"), left: false, same_source: true, ask_data: false, changes: [], same_version: false, same_files: false, loses: "", ...more };
      sent.answers["plugin.inspect"] = preview({ plugin: plugin({ version: "1.1.0", ...p }), replaces });
      const w = await page(list([plugin()]));
      await button(w, "选文件").trigger("click");
      await flushPromises();
      const all = w.find('[role="dialog"]').findAll(".plugin-loses");
      return all.map((x) => [x.text(), x.element.closest(".plugin-changes") === null]);
    };
    // from one to the next: nothing
    expect(await said({})).toEqual([]);
    // the version that is kept, by all three ways; and another one
    for (const from of [{ same_source: true }, { same_source: false, ask_data: true }, { same_source: false }]) {
      expect(await said({ loses: "1.1.0", ...from })).toEqual([["上次用 1.1.0 时存的数据还留着，这样装就没有了。想要那时的数据，先取消，点「退回 1.1.0…」。", true]]);
      expect(await said({ loses: "1.2.0", ...from })).toEqual([["上次用 1.2.0 时存的数据会没有：以前的版本只留一份。想留着，先取消。", true]]);
    }
    // (rules only: there is no data)
    expect(await said({ loses: "1.1.0" }, { code: false })).toEqual([]);
  });

  it("says before the plugin goes and its data stays, what doesn't", async () => {
    const asked = async (more: Partial<PluginInfo>) => {
      const w = await page(list([plugin({ previous: "1.2.0", ...more })]));
      await button(w, "详情").trigger("click");
      await button(w, "卸载，留着数据…").trigger("click");
      return w.text();
    };
    expect(await asked({})).not.toContain("1.2.0 时存的不留");
    expect(await asked({ previous_apart: true })).toContain("删掉插件，留着它存的数据？上次用 1.2.0 时存的不留。");
  });

  it("says why there is nothing newer to use, and that the author changed a released version", async () => {
    const old = plugin({ source: repo("v1.0.0", "aa"), update: { version: "2.0.0", commits: false, retagged: true, problem: "" } });
    const w = await page(list([old]));
    expect(w.text()).toContain("作者改动了已经发布的版本 1.0.0");
    sent.answers["plugin.inspect"] = preview({ plugin: old, skipped: ["2.0.0：要 SpaceKnife >=99"] });
    await button(w, "看看有什么不同").trigger("click");
    await flushPromises();
    expect(w.find('[role="dialog"]').exists()).toBe(false);
    expect(w.find('[role="alert"]').text()).toContain("要 SpaceKnife >=99");
    // only that one was changed: it is looked at itself
    sent.answers["plugin.list"] = list([{ ...old, update: { version: "", commits: false, retagged: true, problem: "" } }]);
    const again = await page(sent.answers["plugin.list"] as PluginList);
    await button(again, "看看有什么不同").trigger("click");
    await flushPromises();
    expect(last()[1]).toMatchObject({ version: "1.0.0" });
  });

  const offer: PluginOffer = { id: "spaceknife.helper", name: "助手", description: "回答问题", icon: "", listed: false, code: true, version: "1.0.0", size: 2048, permissions: ["读扫描结果", "联网"], problem: "", installed: "", by_name: false };
  const catalog: PluginCatalog = { offers: [offer], nowhere: false, tryout: "", catalog_at: Date.now() / 1000, advisories_at: Date.now() / 1000, advisories_made: "2026-12-28T00:00:00Z", old: false, due: false, problem: "" };

  it("says them, the listed ones and what is installed again in another interface language", async () => {
    const said = (official: string, listed: string, installed: string) => ({
      ...list([plugin({ name: installed })]),
      catalog: { ...catalog, offers: [{ ...offer, name: official, description: official }, { ...offer, id: "lenny.helper", listed: true, name: listed, description: listed }] },
    });
    const w = await page(said("官方的", "收录的", "装着的"));
    for (const x of ["官方的", "收录的", "装着的"]) expect(w.text()).toContain(x);
    sent.answers["plugin.list"] = said("An official one", "A listed one", "An installed one");
    setLang("en");
    set({ lang: "en" });
    await flushPromises();
    for (const x of ["An official one", "A listed one", "An installed one"]) expect(w.text()).toContain(x);
    for (const x of ["官方的", "收录的", "装着的"]) expect(w.text()).not.toContain(x);
  });

  it("fetches the catalogs only when it is time to, and installs one of them through the dialog", async () => {
    sent.answers["plugin.catalog"] = { ...list([]), catalog };
    const w = await page({ ...list([]), catalog: { ...catalog, offers: [], advisories_at: 0, due: true } });
    await flushPromises();
    expect(sent.calls.filter(([m]) => m === "plugin.catalog")).toEqual([["plugin.catalog", { force: false }]]);
    expect(w.text()).toContain("2026-12-28");
    sent.answers["plugin.inspect"] = preview({ plugin: plugin({ id: offer.id, source: { ...plugin().source, kind: "official" } }), versions: ["1.0.0", "0.9.0"] });
    expect(w.find(".plugin-offered").text()).toContain("会问你要的权限：读扫描结果 · 联网");
    await button(w, "安装…").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.inspect", { path: "", id: "", repository: "", catalog: offer.id, version: "" }]);
    expect(w.find('[role="dialog"]').text()).toContain("官方");
    await w.find("select").setValue("0.9.0");
    expect(last()[1]).toMatchObject({ catalog: offer.id, version: "0.9.0" });

    sent.calls = [];
    await page({ ...list([]), catalog });
    expect(sent.calls.map(([m]) => m)).toEqual(["plugin.list"]);
  });

  it("always shows the official ones, and says why they can't be had now", async () => {
    const named = { ...offer, version: "", size: 0, by_name: true };
    const never = { ...catalog, offers: [named], catalog_at: 0 };
    const cases: [Partial<PluginList>, string, boolean][] = [
      [{ catalog: never }, "还没有取到。下面是这份程序自带的名单", true],
      [{ catalog: { ...never, problem: "没有回应" } }, "没有取到：没有回应", true],
      [{ catalog: { ...never, nowhere: true } }, "两处都没有找到官方插件的名单。下面是这份程序自带的", true],
      [{ catalog, no_code: "从微软商店装的只能用扩展包" }, "从微软商店装的只能用扩展包", true],
      [{ catalog: { ...catalog, old: true } }, "超过 14 天没有取到新的", true],
    ];
    for (const [l, says, fetches] of cases) {
      const w = await page({ ...list([]), ...l });
      const own = w.find(".plugins-official");
      expect(own.find(".plugins-state").text()).toContain(says);
      expect(own.find(".plugin-offered").text()).toContain("回答问题");
      expect(own.findAll("button").some((b) => /取$/.test(b.text()))).toBe(fetches);
      expect(own.findAll("button").find((b) => b.text() === "安装…")!.attributes("disabled") === undefined).toBe(says.includes("14 天"));
      w.unmount();
    }
    const w = await page({ ...list([]), catalog: { ...catalog, offers: [], tryout: "D:/try" } });
    expect(w.find(".plugins-official").text()).toContain("官方插件来自 D:/try");
    expect(w.find(".plugins-official").text()).toContain("没有官方插件的名单");
  });

  it("shows an installed official one with the version there is now", async () => {
    const p = plugin({ id: offer.id, version: "1.0.0", source: { ...plugin().source, kind: "official" } });
    const there = { ...catalog, offers: [{ ...offer, installed: "1.0.0", version: "1.1.0" }] };
    let w = await page({ ...list([p]), catalog: there });
    expect(w.find(".plugin-offered").text()).toMatch(/1\.0\.0.*已安装/);
    w.unmount();
    w = await page({ ...list([{ ...p, update: { version: "1.1.0", commits: false, retagged: false, problem: "" } }]), catalog: there });
    expect(w.find(".plugin-offered").text()).toContain("有新版本 1.1.0");
    sent.answers["plugin.inspect"] = preview();
    await w.find(".plugin-offered button").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.inspect", { path: "", id: "", repository: "", catalog: offer.id, version: "" }]);
  });

  it("tells what is known against a plugin, and leaves it to the user", async () => {
    const a = { entry: 3, date: "2026-12-28", reason: "偷传文件名", advice: "建议停用", mark: "3-aa", seen: false, more: 0 };
    const w = await page(list([plugin({ advisories: [a] })]));
    const note = w.find('[role="note"]');
    for (const said of ["SpaceKnife 写于 2026-12-28，第 3 条", "偷传文件名", "建议：建议停用", "用不用由你决定"]) expect(note.text()).toContain(said);
    const toggle = () => w.find('[aria-label="启用「页面」"]');
    // nothing was done to it
    expect([toggle().attributes("aria-checked"), toggle().attributes("disabled")]).toEqual(["true", undefined]);
    expect(note.findAll("button").map((b) => b.text())).toEqual(["停用", "知道了"]);

    // off, and on again: told first, and then as they like
    sent.answers["plugin.enable"] = list([plugin({ advisories: [a], enabled: false })]);
    await button(w, "停用").trigger("click");
    await flushPromises();
    expect(last()).toEqual(["plugin.enable", { id: "lenny.page", enabled: false }]);
    await toggle().trigger("click");
    expect(last()[1]).toMatchObject({ enabled: false });
    sent.answers["plugin.seen"] = list([plugin({ advisories: [{ ...a, seen: true }], enabled: false })]);
    sent.answers["plugin.enable"] = list([plugin({ advisories: [{ ...a, seen: true }] })]);
    await button(w, "仍然启用").trigger("click");
    await flushPromises();
    expect(sent.calls.slice(-2)).toEqual([
      ["plugin.seen", { id: "lenny.page", marks: ["3-aa"] }],
      ["plugin.enable", { id: "lenny.page", enabled: true }],
    ]);
    // put away: not stressed again, still there under 「详情」
    expect(w.find('[role="note"]').exists()).toBe(false);
    await button(w, "详情").trigger("click");
    expect(w.find('[role="note"]').text()).toContain("偷传文件名");
  });

  it("tells it first in the dialog, which goes on all the same", async () => {
    const a = { entry: 3, date: "", reason: "偷传文件名", advice: "建议停用", mark: "3-aa", seen: false, more: 0 };
    const w = await page(list([]));
    sent.answers["plugin.inspect"] = preview({ plugin: plugin({ advisories: [a] }) });
    await button(w, "选文件").trigger("click");
    await flushPromises();
    const body = w.find(".plugin-dialog-body");
    expect(body.element.firstElementChild!.textContent).toContain("偷传文件名");
    const go = button(w, "仍然安装并启用");
    expect(go.attributes("disabled")).toBeUndefined();
    sent.answers["plugin.install"] = list([plugin()]);
    await go.trigger("click");
    await flushPromises();
    expect(last()[1]).toMatchObject({ seen: ["3-aa"] });
  });

  // docs/plugins-security-review.md, 11-06: the texts were put into the program's own question
  it("says all that is known of the version before, beside the question and not in it", async () => {
    const say = (entry: number, reason: string, more = 0) => ({ entry, date: "", reason, advice: "换一个版本", mark: `${entry}-a`, seen: true, more });
    const w = await page(list([plugin({ version: "1.1.0", previous: "1.0.0", previous_advisories: [say(1, "第一件"), say(2, "第二件", 7)] })]));
    await button(w, "详情").trigger("click");
    await button(w, "退回 1.0.0…").trigger("click");
    const note = w.find('.plugin-back [role="note"]').text();
    for (const said of ["第一件", "第二件", "还有 7 条没有列出"]) expect(note).toContain(said);
    expect(w.find(".plugin-back .class-confirm").text()).not.toContain("第一件");
    sent.answers["plugin.rollback"] = list([plugin()]);
    await button(w, "仍然退回").trigger("click");
    expect(sent.calls.at(-1)).toEqual(["plugin.rollback", { id: "lenny.page" }]);
  });

  it("says when the system keeps plugins in with one layer less, and leaves it to the user", async () => {
    const w = await page({ ...list([]), no_sandbox: true });
    expect(w.text()).toContain("这台电脑上少一层系统隔离");
    for (const code of [true, false]) {
      sent.answers["plugin.inspect"] = preview({ preview_id: String(code), plugin: plugin({ code }) });
      await button(w, "选文件").trigger("click");
      await flushPromises();
      const dialog = w.find('[role="dialog"]');
      expect(dialog.text().includes("少一层系统隔离")).toBe(code);
      expect(button(w, "安装并启用").attributes("disabled")).toBeUndefined();
      await dialog.findAll("button").find((b) => b.text() === "取消")!.trigger("click");
    }
  });

  it("asks for each of the author's addresses by itself", async () => {
    const at = (id: string, allowed: boolean) => ({ id, title: id, url: `https://${id}.example`, placeholder: "", fixed: true, reach: "public", allowed, new: false, suggest: "" });
    const w = await page(list([]));
    sent.answers["plugin.inspect"] = preview({ plugin: plugin({ endpoints: [at("one", true), at("two", false)] }) });
    await button(w, "选文件").trigger("click");
    await flushPromises();
    const boxes = w.findAll(".plugin-addresses input");
    expect(boxes.map((b) => (b.element as HTMLInputElement).checked)).toEqual([true, false]);
    await boxes[0]!.setValue(false);
    await boxes[1]!.setValue(true);
    sent.answers["plugin.install"] = list([plugin()]);
    await button(w, "安装并启用").trigger("click");
    await flushPromises();
    expect(last()[1]).toMatchObject({ addresses: { one: false, two: true } });
  });
});
