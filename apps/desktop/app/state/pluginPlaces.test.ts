// @vitest-environment happy-dom
// Where a plugin's page is (docs/plugins.md, section 5.3): the panel or a tab, one page all the
// while; one plugin at a time, and the user is asked before one that is at work is ended.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginInfo } from "@/protocol/generated";

const { asked } = vi.hoisted(() => ({ asked: { calls: [] as [string, Record<string, unknown>][], answers: {} as Record<string, unknown> } }));
vi.mock("@/state/actions", async (actual) => ({
  ...(await actual<object>()),
  call: vi.fn(async (method: string, params: Record<string, unknown>) => {
    asked.calls.push([method, params]);
    return asked.answers[method] ?? { plugins: [] };
  }),
}));

// (before the actions: those import it too, and it is to have the ones above)
import { choosePlugin, closePlugin, launchPlugin, makeView, movePlugin, onPluginView, openPlugin, pluginInSight, putBeside, resizePlugin, runPluginCommand, switchPlugin } from "./plugins";
import { call, closeTab, newStartTab } from "@/state/actions";
import { activeTab, get, resetState, set } from "./store";

const plugin = (id: string, p: Partial<PluginInfo> = {}) =>
  ({ id, name: id, icon: "", source: { kind: "file" }, advisories: [], opens: ["right", "tab"], width: 0, height: 0, code: true, enabled: true, state: "good", busy: false, commands: [], places: [], ...p }) as unknown as PluginInfo;
const settle = () => new Promise((r) => setTimeout(r));
const shell = { opened: [] as string[], closed: [] as string[] };
const kinds = () => get().tabs.map((x) => x.kind);

async function up(p: PluginInfo) {
  openPlugin(p);
  await makeView({ x: 0, y: 0, width: 300, height: 300 }, "#ffffff");
  onPluginView({ view: `v-${p.id}`, plugin: p.id, news: "ready", detail: "", busy: null, looks: [] });
  await settle();
}

beforeEach(() => {
  resetState();
  localStorage.clear();
  Object.assign(asked, { calls: [], answers: {} });
  Object.assign(shell, { opened: [], closed: [] });
  vi.stubGlobal("window", Object.assign(window, { sk: { plugins: { open: async (id: string) => (shell.opened.push(id), `v-${id}`), close: (v: string) => shell.closed.push(v), place: () => undefined, focus: () => undefined } } }));
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a plugin in a tab", () => {
  it("moves between the panel and a tab with the same page, and is where it was the next time", async () => {
    await up(plugin("lenny.a"));
    expect(kinds()).toEqual(["start"]);
    movePlugin("tab");
    expect([kinds(), activeTab().title, pluginInSight()]).toEqual([["start", "plugin"], "lenny.a", true]);
    movePlugin("right");
    expect([kinds(), pluginInSight()]).toEqual([["start"], true]);
    movePlugin("tab");
    expect([shell.opened, shell.closed, get().plugin!.view]).toEqual([["lenny.a"], [], "v-lenny.a"]);

    await closeTab(activeTab().id); // its tab is it
    expect([shell.closed, get().plugin, kinds()]).toEqual([["v-lenny.a"], null, ["start"]]);
    openPlugin(plugin("lenny.a"));
    expect(kinds()).toEqual(["start", "plugin"]);
  });

  it("goes on out of sight, and its icon brings it back", async () => {
    await up(plugin("lenny.a", { opens: ["tab"] }));
    const [first, own] = get().tabs;
    set({ active: first!.id });
    expect([pluginInSight(), get().plugin!.phase]).toEqual([false, "ready"]);
    await launchPlugin("lenny.a");
    expect(get().active).toBe(own!.id);
    movePlugin("right"); // it doesn't do that
    expect(get().plugin!.at).toBe("tab");
  });

  it("puts the panel away with the icon that opened it", async () => {
    await up(plugin("lenny.a"));
    await launchPlugin("lenny.a");
    expect([pluginInSight(), get().plugin!.view]).toEqual([false, "v-lenny.a"]);
    await launchPlugin("lenny.a");
    expect(pluginInSight()).toBe(true);
  });

  it("is told of the view beside it", async () => {
    const [tab] = get().tabs;
    set({ tabs: [{ ...tab!, kind: "scan", scanId: "s1", viewIds: ["view-1"] }] });
    await up(plugin("lenny.a", { opens: ["tab"] }));
    expect(asked.calls.filter(([m]) => m === "plugin.context").map(([, a]) => a.view_id)).toEqual(["view-1", "view-1"]);
  });

  it("obeys the window's keys in its own tab only", async () => {
    await up(plugin("lenny.a"));
    const key = (detail: string) => onPluginView({ view: "v-lenny.a", plugin: "lenny.a", news: "key", detail, busy: null, looks: [] });
    newStartTab();
    const before = get().active;
    key("close");
    key("next");
    expect([get().active, get().tabs.length, get().plugin?.view]).toEqual([before, 2, "v-lenny.a"]);
    movePlugin("tab");
    key("previous");
    expect(get().active).toBe(before);
    key("previous"); // it isn't there any more
    expect(get().active).toBe(before);
    await launchPlugin("lenny.a");
    key("close");
    expect([get().plugin, get().tabs.length]).toEqual([null, 2]);
  });

  it("takes its tab along when it ends", async () => {
    await up(plugin("lenny.a", { opens: ["tab"] }));
    onPluginView({ view: "v-lenny.a", plugin: "lenny.a", news: "ended", detail: "closed", busy: null, looks: [] });
    expect([get().plugin, kinds()]).toEqual([null, ["start"]]);
  });
});

describe("where the user has it", () => {
  it("is of each plugin, with its size, and only where the plugin can be", async () => {
    await up(plugin("lenny.a", { opens: ["left", "right", "tab"], width: 420 }));
    expect([get().plugin!.at, get().plugin!.width, get().plugin!.height]).toEqual(["left", 420, 280]);
    resizePlugin({ width: 700 }, true);
    movePlugin("right");
    movePlugin("bottom"); // it isn't made for that
    expect(get().plugin!.at).toBe("right");
    closePlugin();
    openPlugin(plugin("lenny.b", { opens: ["left", "right", "tab"] }));
    expect([get().plugin!.at, get().plugin!.width]).toEqual(["left", 320]);
    openPlugin(plugin("lenny.a", { opens: ["left", "right", "tab"], width: 420 }));
    expect([get().plugin!.at, get().plugin!.width]).toEqual(["right", 700]);
    // a newer version that can't be there any more
    closePlugin();
    openPlugin(plugin("lenny.a", { opens: ["tab"] }));
    expect(get().plugin!.at).toBe("tab");
  });

  it("comes out of its tab to where it was beside the picture", async () => {
    await up(plugin("lenny.a", { opens: ["tab", "left", "right", "bottom"] }));
    expect(putBeside()).toBe(true);
    expect(get().plugin!.at).toBe("left");
    movePlugin("bottom");
    movePlugin("tab");
    putBeside();
    expect(get().plugin!.at).toBe("bottom");
    closePlugin();
    openPlugin(plugin("lenny.a", { opens: ["tab", "left", "right", "bottom"] })); // what was moved for a moment isn't what the user chose
    expect(get().plugin!.at).toBe("tab");
  });
});

describe("another plugin", () => {
  it("is opened at once when the open one does nothing", async () => {
    await up(plugin("lenny.a", { opens: ["tab"] }));
    asked.answers["plugin.list"] = { plugins: [plugin("lenny.a"), plugin("lenny.b")] };
    await runPluginCommand("lenny.b", "go");
    expect([get().pluginSwitch, get().plugin!.id, kinds()]).toEqual([null, "lenny.b", ["start"]]);
  });

  it("asks first when the open one is at work", async () => {
    await up(plugin("lenny.a"));
    asked.answers["plugin.list"] = { plugins: [plugin("lenny.a", { busy: true }), plugin("lenny.b")] };
    await runPluginCommand("lenny.b", "go");
    expect([get().plugin!.id, get().pluginSwitch?.from]).toEqual(["lenny.a", "lenny.a"]);
    switchPlugin(false);
    expect([get().plugin!.id, get().pluginSwitch]).toEqual(["lenny.a", null]);
    await choosePlugin(plugin("lenny.b"), (view) => call("plugin.command", { view, command: "go" }));
    switchPlugin(true);
    expect(get().plugin!.id).toBe("lenny.b");
    await makeView({ x: 0, y: 0, width: 300, height: 300 }, "#ffffff");
    onPluginView({ view: "v-lenny.b", plugin: "lenny.b", news: "ready", detail: "", busy: null, looks: [] });
    await settle();
    expect(asked.calls.filter(([m]) => m === "plugin.command")).toEqual([["plugin.command", { view: "v-lenny.b", command: "go" }]]);
  });
});
