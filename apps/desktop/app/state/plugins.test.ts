// @vitest-environment happy-dom
// The open plugin (state/plugins.ts): one view for one panel, whatever comes in between.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginAskEvent, PluginViewEvent } from "@/protocol/generated";

const { shell } = vi.hoisted(() => ({ shell: { opened: [] as string[], closed: [] as [string, boolean][], focus: [] as boolean[], answer: null as null | ((v: string) => void), fail: null as null | ((e: Error) => void) } }));
const { asked } = vi.hoisted(() => ({ asked: { calls: [] as [string, Record<string, unknown>][], answers: {} as Record<string, unknown>, went: [] as unknown[][] } }));
vi.mock("@/state/actions", () => ({
  call: vi.fn(async (method: string, params: Record<string, unknown>) => {
    asked.calls.push([method, params]);
    return asked.answers[method] ?? { plugins: [] };
  }),
  viewCall: vi.fn(async (...a: unknown[]) => void asked.went.push(a)),
  dropTab: vi.fn(),
  activate: vi.fn((id: string) => void asked.went.push(["activate", id])),
  openPluginScan: vi.fn(async (...a: unknown[]) => void asked.went.push(["tab", ...a])),
  dropPluginScan: vi.fn((id: string) => void asked.went.push(["untab", id])),
  openSettingsTab: vi.fn((page: string) => void asked.went.push(["settings", page])),
}));

import { setLang } from "@/lib/i18n";

import { answerPlugin, closePlugin, lookAtQuestion, makeView, onPluginAsk, onPluginView, openPlugin, reopenPlugin, runPluginCommand, savePluginFile, sayPluginsAgain, userActs } from "./plugins";
import { get, set } from "./store";

const source = { kind: "file" as const, url: "", path: "", tag: "", commit: "", verified: false, via: "" };
const open = (id = "lenny.a") => openPlugin({ id, name: id, icon: "", source, advisories: [], opens: ["right"], width: 0, height: 0 });
const place = { x: 1, y: 2, width: 300, height: 400 };
const make = () => makeView(place, "#ffffff");
const tell = (e: Partial<PluginViewEvent>) => onPluginView({ view: "v1", plugin: "lenny.a", news: "ready", detail: "", busy: null, looks: [], ...e });
const settle = () => new Promise((r) => setTimeout(r));

beforeEach(() => {
  Object.assign(asked, { calls: [], answers: {}, went: [] });
  Object.assign(shell, { opened: [], closed: [], focus: [], answer: null, fail: null });
  vi.stubGlobal("window", Object.assign(window, {
    sk: {
      plugins: {
        open: (id: string) => new Promise((ok, no) => ((shell.answer = ok), (shell.fail = no), shell.opened.push(id))),
        close: (view: string, hung: boolean) => shell.closed.push([view, hung]),
        place: () => undefined,
        focus: (p: boolean) => shell.focus.push(p),
      },
    },
  }));
  set({ plugin: null, paletteOpen: false, pluginFill: null, toast: null, looking: null });
  setLang("zh-CN");
  vi.spyOn(document, "hasFocus").mockReturnValue(false); // the keyboard is with the plugin
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the open plugin", () => {
  it("makes one view, however often the panel moves meanwhile", async () => {
    open();
    void make();
    await settle();
    void make();
    await settle();
    expect(shell.opened).toEqual(["lenny.a"]);
    tell({}); // the page may be up before the shell's answer is here
    shell.answer!("v1");
    await settle();
    expect(get().plugin).toMatchObject({ view: "v1", phase: "ready" });
    void make();
    await settle();
    expect(shell.opened).toHaveLength(1);
  });

  it("closes a view that is no longer wanted when it comes", async () => {
    open();
    void make();
    await settle();
    closePlugin();
    shell.answer!("v1");
    await settle();
    expect(shell.closed).toEqual([["v1", false]]);
    expect(get().plugin).toBeNull();
  });

  // docs/plugins.md, section 8.9
  it("opens again by itself where it was when its author has built it anew, with nothing it was asking", async () => {
    open();
    void make();
    await settle();
    shell.answer!("v1");
    await settle();
    tell({});
    set({ plugin: { ...get().plugin!, question: { request: 1, dialog: true }, save: { request: 2, name: "a.txt" } } });
    tell({ news: "ended", detail: "changed" });
    expect(get().plugin).toMatchObject({ id: "lenny.a", view: "", phase: "opening", message: "", question: null, save: null, hidden: false });
    void make();
    await settle();
    expect(shell.opened).toHaveLength(2);
    shell.answer!("v2");
    await settle();
    expect(get().plugin?.view).toBe("v2");
    // what it built asks for more: the panel stays, and says so
    tell({ view: "v2", news: "ended", detail: "refused" });
    expect(get().plugin).toMatchObject({ phase: "ended", view: "" });
    expect(get().plugin?.message).toContain("要重新安装一次");
  });

  it("says why it stopped, and opens again", async () => {
    open();
    void make();
    await settle();
    shell.answer!("v1");
    await settle();
    tell({ news: "silent" });
    expect(get().plugin?.phase).toBe("silent");
    tell({ news: "answers" });
    expect(get().plugin?.phase).toBe("ready");
    tell({ view: "other", news: "ended", detail: "memory" });
    expect(get().plugin?.phase).toBe("ready");
    tell({ news: "ended", detail: "memory" });
    expect(get().plugin).toMatchObject({ phase: "ended", view: "" });
    expect(get().plugin?.message).toContain("1 GB");
    reopenPlugin();
    void make();
    await settle();
    expect(shell.opened).toHaveLength(2);
    shell.fail!(new Error("不行"));
    await settle();
    expect(get().plugin).toMatchObject({ phase: "ended", message: "不行" });
  });

  it("gives the window's keys back to the window", async () => {
    open();
    tell({ news: "key", detail: "palette" });
    expect(shell.focus).toEqual([false]);
    expect(get().paletteOpen).toBe(true);
  });

  it("does nothing where there is no shell", () => {
    window.sk.plugins = null;
    open();
    expect(get().plugin).toBeNull();
  });

  it("is called by its name in the interface language, wherever the window says it", async () => {
    const list = (zh: boolean) => {
      const one = (id: string, name: string) => ({ id, name, description: "", icon: "", source, advisories: [], opens: ["tab"], commands: [{ id: "ask", title: zh ? "问" : "Ask", when: "always" }], places: [], permissions: [], quotes: false, code: true, enabled: true, state: "good", following: "", update: null });
      return { enabled: true, plugins: zh ? [one("lenny.a", "甲"), one("lenny.b", "乙")] : [one("lenny.a", "First"), one("lenny.b", "Second")] };
    };
    const [a] = list(true).plugins as unknown as Parameters<typeof openPlugin>[0][];
    openPlugin(a!);
    tell({ news: "ended", detail: "memory" });
    set({ looking: { view: "", name: "甲", places: [] } });
    expect(get().plugin!.message).toContain("内存");
    asked.answers["plugin.list"] = list(false);
    setLang("en");
    sayPluginsAgain();
    await settle();
    const s = get();
    expect(s.plugin).toMatchObject({ name: "First", phase: "ended" });
    expect(s.plugin!.message).toMatch(/^[\x20-\x7e]+$/);
    expect(s.tabs.find((x) => x.kind === "plugin")!.title).toBe("First");
    expect(s.looking!.name).toBe("First");
    expect(s.pluginOffers.map((p) => [p.name, p.commands[0]!.title])).toEqual([["First", "Ask"], ["Second", "Ask"]]);
    // what isn't one of the program's words stays as it was said
    reopenPlugin();
    void make();
    await settle();
    shell.fail!(new Error("不行"));
    await settle();
    sayPluginsAgain();
    await settle();
    expect(get().plugin!.message).toBe("不行");
  });
});

describe("what the open plugin asks of the window", () => {
  const ask = (e: Partial<PluginAskEvent>) => onPluginAsk({ view: "v1", plugin: "lenny.a", request: 7, what: "toast", name: "", scan_id: "", path: "", front: false, scan: null, stage: null, hover: null, show: null, ...e });
  const up = async () => {
    open();
    void make();
    await settle();
    shell.answer!("v1");
    await settle();
    asked.calls.length = 0;
  };

  it("says a notice with the plugin's name, and only the open one's", async () => {
    await up();
    await ask({ name: "好了" });
    await ask({ plugin: "lenny.b", name: "不是我" });
    expect(JSON.stringify(get().toast)).toContain("插件「lenny.a」：好了");
  });

  it("asks where to save, and answers with that", async () => {
    await up();
    const saveFile = vi.fn(async () => "/tmp/list.csv");
    Object.assign(window.sk, { dialog: { saveFile } });
    await ask({ what: "save", name: "list.csv" });
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ defaultName: "list.csv", filters: [{ name: "CSV", extensions: ["csv"] }] }));
    expect(asked.calls).toEqual([["plugin.answer", { view: "v1", request: 7, path: "/tmp/list.csv" }]]);
  });

  it("asks in the panel first once a file was turned down", async () => {
    await up();
    const saveFile = vi.fn(async (): Promise<string | null> => null);
    Object.assign(window.sk, { dialog: { saveFile } });
    await ask({ what: "save", name: "a.txt" });
    expect(asked.calls).toEqual([["plugin.answer", { view: "v1", request: 7, path: null }]]);
    // no dialog of its own accord any more
    await ask({ what: "save", request: 8, name: "b.txt" });
    expect(saveFile).toHaveBeenCalledTimes(1);
    expect(get().plugin!.save).toEqual({ request: 8, name: "b.txt" });
    await savePluginFile(8, null);
    expect(asked.calls.at(-1)).toEqual(["plugin.answer", { view: "v1", request: 8, path: null }]);
    expect(saveFile).toHaveBeenCalledTimes(1);
    await ask({ what: "save", request: 9, name: "c.txt" });
    saveFile.mockResolvedValueOnce("/tmp/c.txt");
    await savePluginFile(9, "c.txt");
    expect(asked.calls.at(-1)).toEqual(["plugin.answer", { view: "v1", request: 9, path: "/tmp/c.txt" }]);
    expect(get().plugin!.save).toBeNull();
  });

  it("asks about a large scan, in the panel when the user said no a moment ago", async () => {
    await up();
    const scan = (quiet: boolean) => ({ places: [], items: null, together: 0, quiet });
    await ask({ what: "scan", scan: scan(false) });
    expect(get().plugin!.question).toMatchObject({ request: 7, dialog: true });
    await answerPlugin(true, true);
    expect(asked.calls.at(-1)).toEqual(["plugin.answer", { view: "v1", request: 7, path: null, may: { allow: true, remember: true } }]);
    expect(get().plugin!.question).toBeNull();
    await ask({ what: "scan", request: 8, scan: scan(true) });
    expect(get().plugin!.question!.dialog).toBe(false);
    lookAtQuestion();
    expect(get().plugin!.question!.dialog).toBe(true);
    // nobody waits for the answer any more: an answer now would be to nothing
    await ask({ what: "gone", request: 7 });
    expect(get().plugin!.question).not.toBeNull();
    await ask({ what: "gone", request: 8 });
    expect(get().plugin!.question).toBeNull();
    const before = asked.calls.length;
    await answerPlugin(true, false);
    expect(asked.calls).toHaveLength(before);
  });

  it("gives a scan its tab, which is the user's once they do something in it", async () => {
    await new Promise((r) => setTimeout(r, 550)); // a panel went away just before: clicks are held off
    await up();
    await ask({ what: "tab", name: "lenny.a", scan_id: "s1", front: true });
    await ask({ what: "untab", plugin: "closed.meanwhile", scan_id: "s1" });
    expect(asked.went).toEqual([["tab", "s1", "lenny.a", true], ["untab", "s1"]]);
    document.body.innerHTML = '<div class="titlebar"></div><div class="app-main"><div class="picture"></div><div class="plugin-column"><p></p></div></div>';
    set({ tabs: [{ id: "t", kind: "scan", scanId: "s1", viewIds: [], focusedPane: 0, title: "x", plugin: "A" }], active: "t" });
    const act = (at: string, isTrusted = true) => userActs({ type: "pointerdown", isTrusted, target: document.querySelector(at) } as unknown as Event);
    act(".titlebar");
    act(".plugin-column p");
    act(".picture", false);
    expect(get().tabs[0]!.mine).toBeUndefined();
    asked.calls.length = 0;
    act(".picture");
    act(".picture");
    await settle();
    expect(get().tabs[0]!.mine).toBe(true);
    expect(asked.calls.filter(([m, a]) => m === "plugin.context" && a.touched)).toHaveLength(1);
  });

  it("says where the user is once what it said before has arrived", async () => {
    await up();
    await settle();
    asked.calls.length = 0;
    let arrived!: () => void;
    asked.answers["plugin.context"] = new Promise<object>((ok) => (arrived = () => ok({})));
    const said = () => asked.calls.filter(([m]) => m === "plugin.context").length;
    tell({ news: "answers" });
    tell({ news: "answers" });
    await settle();
    expect(said()).toBe(1);
    arrived();
    await settle();
    expect(said()).toBe(2);
  });

  it("opens the settings at the field it needs", async () => {
    await up();
    await ask({ what: "fill", name: "key" });
    expect(get().pluginFill).toEqual({ plugin: "lenny.a", field: "key" });
    expect(asked.went).toEqual([["settings", "plugins"]]);
  });

  it("does not open the palette over a question", async () => {
    await up();
    const modal = document.body.appendChild(Object.assign(document.createElement("div"), { className: "modal-back" }));
    tell({ news: "key", detail: "palette" });
    expect(get().paletteOpen).toBe(false);
    modal.remove();
    tell({ news: "key", detail: "palette" });
    expect(get().paletteOpen).toBe(true);
  });

  it("does not take the user away while they are in the window", async () => {
    await up();
    vi.mocked(document.hasFocus).mockReturnValue(true);
    tell({ news: "key", detail: "palette" });
    await ask({ what: "fill", name: "key" });
    await ask({ what: "reveal", scan_id: "s1", path: "/a" });
    expect([get().paletteOpen, get().pluginFill, asked.went]).toEqual([false, null, []]);
    expect(get().toast).toContain("要你在设置里填一项");
    // unless they just chose one of its commands
    await runPluginCommand("lenny.a", null);
    await ask({ what: "fill", name: "key" });
    expect(get().pluginFill).toEqual({ plugin: "lenny.a", field: "key" });
  });

  it("runs a command after the page is up, when it wasn't", async () => {
    asked.answers["plugin.list"] = { plugins: [{ id: "lenny.a", name: "A", icon: "", source, code: true, opens: ["right"] }] };
    void runPluginCommand("lenny.a", "go");
    await settle();
    void make();
    await settle();
    shell.answer!("v1");
    await settle();
    const commands = () => asked.calls.filter(([m]) => m === "plugin.command").map(([, a]) => a);
    expect(commands()).toEqual([]);
    tell({});
    await settle();
    expect(commands()).toEqual([{ view: "v1", command: "go" }]);
    // up already: at once, and the panel comes back
    get().plugin!.hidden = true;
    await runPluginCommand("lenny.a", "go");
    expect(commands()).toHaveLength(2);
    expect(get().plugin!.hidden).toBe(false);
  });
});
