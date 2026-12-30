// @vitest-environment happy-dom
// Where the window offers the plugins (docs/plugins.md, section 5.3): each says whose it is.

import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

const { ran } = vi.hoisted(() => ({ ran: [] as unknown[] }));
vi.mock("@/state/plugins", async (actual) => ({
  ...(await actual<object>()),
  chooseCommand: (...a: unknown[]) => void ran.push(a),
  launchPlugin: async (id: string) => void ran.push(id),
}));

import ScanDone from "@/components/shell/ScanDone.vue";
import type { PluginPlace } from "@/protocol/generated";
import { userActs } from "@/state/plugins";
import type { PluginOffer } from "@/state/plugins";
import { get, resetState, set } from "@/state/store";

import PluginCards from "./PluginCards.vue";
import PluginLaunchers from "./PluginLaunchers.vue";

const at = (place: PluginPlace["place"], title = ""): PluginPlace => ({ place, command: title && "go", title, shown: true, new: false });
const offer = (n: number, places: PluginPlace[]): PluginOffer => ({ id: `lenny.p${n}`, name: `插件${n}`, description: "看看", icon: "", source: "repository", commands: [], places, quotes: false });

beforeEach(() => {
  resetState();
  ran.length = 0;
  document.body.innerHTML = "";
});

describe("the plugins' places", () => {
  it("are icons in the title bar, in one menu when there are more than four", async () => {
    const w = mount(PluginLaunchers);
    expect(w.find("button").exists()).toBe(false);
    set({ pluginOffers: [offer(1, [at("title")]), offer(2, [])] });
    await nextTick();
    expect(w.findAll("button").map((b) => b.attributes("title"))).toEqual(["插件「插件1」"]);
    await w.find("button").trigger("click");
    expect(ran).toEqual(["lenny.p1"]);

    set({ pluginOffers: [1, 2, 3, 4, 5].map((n) => offer(n, [at("title")])) });
    await nextTick();
    expect(w.findAll("button")).toHaveLength(1);
    await w.find("button").trigger("click");
    expect(w.findAll('[role="menuitem"]').map((b) => b.text())).toEqual(["插件1", "插件2", "插件3", "插件4", "插件5"]);
    await w.findAll('[role="menuitem"]')[4]!.trigger("click");
    expect(ran.at(-1)).toBe("lenny.p5");
    expect(w.find('[role="menu"]').exists()).toBe(false);
  });

  it("are cards on the start page, with where the plugin is from", async () => {
    set({ pluginOffers: [offer(1, [at("start", "删除")]), offer(2, [at("title")])] });
    const w = mount(PluginCards);
    expect(w.findAll(".plugin-card")).toHaveLength(1);
    expect(w.text()).toContain("插件1");
    expect(w.text()).toContain("第三方，未经审核");
    await w.find("button").trigger("click");
    expect(ran).toEqual([["lenny.p1", "go"]]);
  });

  it("are three buttons at most when a scan is done, until the user goes on", async () => {
    const [tab] = get().tabs;
    const scan = { ...tab!, kind: "scan" as const, scanId: "s1", title: "G:" };
    set({ tabs: [scan], pluginOffers: [1, 2, 3, 4].map((n) => offer(n, [at("scan-done", "删除")])) });
    const w = mount(ScanDone, { props: { tab: scan } });
    expect(w.text()).toBe("");
    set({ scanDone: "s1" });
    await nextTick();
    expect(w.text()).toContain("G: 扫完了");
    expect(w.findAll(".plugin-offer").map((b) => b.text())).toEqual(["删除（插件「插件1」）", "删除（插件「插件2」）", "删除（插件「插件3」）"]);

    const picture = document.body.appendChild(Object.assign(document.createElement("div"), { className: "panes" }));
    picture.addEventListener("pointerdown", userActs);
    picture.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await flushPromises();
    expect(w.text()).toBe("");
  });
});
