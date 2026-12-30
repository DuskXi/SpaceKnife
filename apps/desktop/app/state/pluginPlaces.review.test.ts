// @vitest-environment happy-dom
// The security review's attacks on a plugin's own tab (docs/plugins-security-review.md, round 23).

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
import { closePlugin, hidePlugin, makeView, movePlugin, onPluginView, openPlugin, pluginInSight, putBeside } from "./plugins";
import { noteUser } from "./pluginShow";
import { activeTab, get, resetState, set } from "./store";

const plugin = (id: string, p: Partial<PluginInfo> = {}) =>
  ({ id, name: id, icon: "", source: { kind: "file" }, advisories: [], opens: ["right", "tab"], code: true, enabled: true, state: "good", busy: false, commands: [], places: [], ...p }) as unknown as PluginInfo;
const settle = () => new Promise((r) => setTimeout(r));
const shell = { opened: [] as string[], closed: [] as string[] };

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

const key = (detail: string) => onPluginView({ view: "v-lenny.a", plugin: "lenny.a", news: "key", detail, busy: null, looks: [] });
/** a click of the user where the plugin's page was a moment ago, and the scan's picture, details or basket are now */
const click = () => {
  const target = document.querySelector(".app-main button")!;
  return ["pointerdown", "pointerup", "click"].map((type) => noteUser({ type, isTrusted: true, target } as unknown as Event)).at(-1)!;
};

/** 用户在扫描的标签里打开着删除篮，再到插件自己的标签里 */
async function inItsTab(): Promise<void> {
  document.body.innerHTML = '<div class="titlebar"></div><div class="app-main"><aside class="basket-drawer"><button>移到回收站</button></aside></div>';
  set({ tabs: [{ id: "scan", kind: "scan", scanId: "s1", viewIds: [], focusedPane: 0, title: "G:" }], active: "scan", basketOpen: true });
  await up(plugin("lenny.a"));
  movePlugin("tab");
  expect([activeTab().kind, pluginInSight()]).toEqual(["plugin", true]);
}

describe("review: a page that leaves its own tab under the user's clicks", () => {
  for (const [name, detail] of [["A", "close"], ["B", "next"]] as const) {
    it(`${name} the page says "${detail}" by itself: the click after it does nothing`, async () => {
      await inItsTab();
      key(detail);
      const held = click();
      console.log(`${name} 页面自己说 ${detail}：现在的标签 ${activeTab().kind}，紧接着的一下被挡住 ${held}`);
      expect(activeTab().kind).toBe("scan");
      expect(held).toBe(true);
    });
  }

  it("C while a question is up, or the window has the keyboard, its keys do nothing", async () => {
    await inItsTab();
    vi.mocked(document.hasFocus).mockReturnValue(true);
    key("next");
    expect(activeTab().kind).toBe("plugin");
    vi.mocked(document.hasFocus).mockReturnValue(false);
    document.body.insertAdjacentHTML("beforeend", '<div class="modal-back"></div>');
    key("close");
    expect(activeTab().kind).toBe("plugin");
  });

  it("D in the panel, or out of sight, its keys leave the tabs alone", async () => {
    await inItsTab();
    set({ active: "scan" });
    key("next");
    key("close");
    expect([activeTab().id, !!get().plugin]).toEqual(["scan", true]);
    movePlugin("right");
    key("next");
    key("close");
    expect([activeTab().id, !!get().plugin]).toEqual(["scan", true]);
  });

  // round 26: the same in every place beside the picture (e2503ed1)
  let later = 0; // each on its own, long after what the one before held off
  for (const at of ["left", "right", "bottom"] as const) {
    it(`E ${at}: put away, closed, moved, or out of its tab, the click after it does nothing`, async () => {
      const held: Record<string, boolean> = {};
      const after = async (what: string, go: () => unknown, start: "left" | "right" | "bottom" | "tab" = at) => {
        resetState();
        document.body.innerHTML = '<div class="titlebar"></div><div class="app-main"><button>x</button></div>';
        set({ tabs: [{ id: "scan", kind: "scan", scanId: "s1", viewIds: [], focusedPane: 0, title: "G:" }], active: "scan" });
        await up(plugin("lenny.a", { opens: ["left", "right", "bottom", "tab"] }));
        movePlugin(start);
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + (later += 60_000) });
        expect(click()).toBe(false); // nothing is held off before
        go();
        held[what] = click();
        vi.useRealTimers();
      };
      await after("收起", () => hidePlugin(true));
      await after("关掉", () => closePlugin());
      await after("挪到整页", () => movePlugin("tab"));
      await after("挪到另一边", () => movePlugin(at === "left" ? "bottom" : "left"));
      await after("从整页出来", () => putBeside(), "tab");
      console.log(`E ${at}：`, JSON.stringify(held));
      expect(Object.values(held)).toEqual([true, true, true, true, true]);
    });
  }
});
