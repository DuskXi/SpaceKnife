// @vitest-environment happy-dom
// A plugin changes the picture (state/pluginShow.ts): only when the user isn't using it, and
// everything goes back.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginShow, PluginShown } from "@/protocol/generated";

const { did } = vi.hoisted(() => ({ did: { calls: [] as unknown[][], answers: [] as PluginShown[] } }));
vi.mock("@/visual/registry", () => ({ registeredLayouts: () => ["drawlist.v1", "flame.v1"] }));
vi.mock("@/visual/hosts", () => ({ hosts: new Map([["v1", { boundsCss: (row: number) => ({ x: 0, y: 0, w: row === 1 ? 1 : 50, h: 50 }) }]]) }));
vi.mock("@/state/actions", async () => {
  const { get, patchView, set } = await import("./store");
  const state = (id: string, p: object) => patchView(id, { state: { ...get().views[id]!.state, ...p } as never });
  return {
    call: vi.fn(async (m: string, p: { shown: PluginShown }) => void (m === "plugin.answer" && did.answers.push(p.shown))),
    carried: (s: { visual: string; detail: number; color_mode: string }) => ({ visual: s.visual, detail: s.detail, color_mode: s.color_mode }),
    setViewSettings: vi.fn(async (id: string, p: { visual?: string; detail?: number; color_mode?: string }) => (did.calls.push(["set", p]), state(id, p))),
    viewCall: vi.fn(async (id: string, m: string, p: { key?: number } = {}) => {
      did.calls.push([m, p.key]);
      if (m === "view.zoom") state(id, { zoom_node: p.key });
      if (m === "view.home") state(id, { zoom_node: 0 });
      if (m === "view.select" || m === "view.reveal") state(id, { selected: p.key ?? null });
    }),
    editFilter: vi.fn(async (id: string, text: string) => {
      did.calls.push(["filter", text]);
      const bad = text === "((" ? [{ severity: "error" }] : [];
      patchView(id, { filterText: text, filterBy: undefined, parse: { diagnostics: bad } as never, filter: { text, active: !!text } as never });
    }),
    activate: vi.fn((id: string) => set({ active: id })),
    closeTab: vi.fn(async (id: string) => set((s) => ({ tabs: s.tabs.filter((x) => x.id !== id) }))),
    openPluginScan: vi.fn(async (scan: string) => set((s) => ({ tabs: [...s.tabs, { id: `t-${scan}`, kind: "scan" as const, scanId: scan, viewIds: ["v2"], focusedPane: 0, title: scan, plugin: "A" }] }))),
  };
});

import { dismissMoved, giveKeys, inSight, keysBack, noteUser, putAway, putBack, showForPlugin, takeKeys, turnToPlugin } from "./pluginShow";
import { choosePlugin, onPluginView } from "./plugins";
import { get, patchView, set, type ViewData } from "./store";

let front = true;
/** whom the shell was told to give the keyboard */
const given: boolean[] = [];
let clock = 1_000_000;
const focus = vi.spyOn(document, "hasFocus");
const view = (scan: string): ViewData =>
  ({
    state: { scan_id: scan, visual: "treemap", detail: 5, color_mode: "class", zoom_node: 0, selected: 9 },
    info: { generation: 3, seq: 1 },
    frame: { info: { seq: 1, generation: 3 }, rowOf: (n: number) => (n > 100 ? -1 : n) },
    filter: null,
    parse: null,
    filterText: "",
    filterSyntax: "skf",
  }) as never;
const show = async (q: Partial<PluginShow>, p: { hidden?: boolean } = {}): Promise<PluginShown> => {
  const all: PluginShow = { back: false, scan_id: "s1", node: null, zoom: false, generation: 3, marks: [], visual: null, depth: null, colors: null, filter: null, point_at: "", note: "", ...q };
  const ev = { view: "p", plugin: "a", request: 1, what: "show" as const, name: "", path: "", scan_id: "", scan: null, stage: null, hover: null, front: false, show: all };
  await showForPlugin(ev, { name: "A", view: "p", hidden: p.hidden ?? false });
  return did.answers.at(-1)!;
};
const act = (type: string, at = ".picture") => noteUser({ type, isTrusted: true, target: document.querySelector(at) } as unknown as Event);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: (clock += 1_000_000) });
  Object.assign(did, { calls: [], answers: [] });
  front = true;
  focus.mockReturnValue(false);
  vi.stubGlobal("window", Object.assign(window, { sk: { plugins: { inFront: async () => front, focus: (p: boolean) => void given.push(p) } } }));
  given.length = 0;
  document.body.innerHTML = '<div class="toolbar"><i data-point="filter"></i><i data-point="basket"></i></div><div class="app-main"><div class="plugin-moved"><b></b></div><div class="picture"></div><div class="plugin-column"><p></p></div></div>';
  for (const e of document.querySelectorAll("[data-point]")) e.getBoundingClientRect = () => ({ width: 10, height: 10, left: 0, top: 0 }) as DOMRect;
  const tab = (id: string, scanId?: string) => ({ id, kind: scanId ? ("scan" as const) : ("start" as const), scanId, viewIds: scanId ? ["v1"] : [], focusedPane: 0, title: id });
  set({ tabs: [tab("t0"), tab("t1", "s1")], active: "t0", views: { v1: view("s1"), v2: view("s2") }, moved: null, pointing: null, menu: null, paletteOpen: false, visuals: [{ id: "treemap", layout: "drawlist.v1", modes: [], available: true }, { id: "flame", layout: "flame.v1", modes: [], available: true }] as never });
  turnToPlugin();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a plugin changes the picture", () => {
  it("does what is asked, says what not, and puts it all back", async () => {
    const r = await show({ node: 4, zoom: true, visual: "flame", depth: 7, colors: "time", filter: "*.mp4", note: "看这里", marks: [{ path: "/a", node: 5 }, { path: "/b", node: 1 }, { path: "/c", node: 500 }] });
    expect(r.done).toEqual(["tab", "visual", "depth", "colors", "filter", "place", "highlight", "note"]);
    expect(r.not_done).toEqual([{ what: "/b", why: "small" }, { what: "/c", why: "small" }]);
    expect(r).toMatchObject({ visual: "flame", depth: 7, colors: "time" });
    const v = () => get().views.v1!;
    expect(v()).toMatchObject({ by: { name: "A" }, filterBy: { name: "A" }, marks: { generation: 3, nodes: [5] } });
    expect(get().moved).toMatchObject({ shown: true, note: "看这里", tabs: ["t1"] });
    // the line is closed: the way back is still to how it was before all of it
    dismissMoved();
    await show({ depth: 2 });
    expect(get().moved!.shown).toBe(true);
    did.calls.length = 0;
    expect(await putBack()).toBe(true);
    expect(v().state).toMatchObject({ visual: "treemap", detail: 5, color_mode: "class", zoom_node: 0, selected: 9 });
    expect(v()).toMatchObject({ filterText: "", filterBy: undefined, by: undefined, marks: undefined });
    expect([get().active, get().moved]).toEqual(["t0", null]);
    expect(await show({ back: true })).toMatchObject({ done: [], not_done: [{ what: "back", why: "nothing" }] });
  });

  it("opens a tab for a scan without one, and closes it again unless the user used it", async () => {
    expect((await show({ scan_id: "s2" })).done).toEqual(["tab"]);
    expect(get().active).toBe("t-s2");
    await putBack();
    expect(get().tabs.map((x) => x.id)).toEqual(["t0", "t1"]);
    await show({ scan_id: "s2" });
    set((s) => ({ tabs: s.tabs.map((x) => (x.id === "t-s2" ? { ...x, mine: true } : x)) }));
    await putBack();
    expect(get().tabs).toHaveLength(3);
  });

  it("isn't given the picture by being opened for what the user points to in it", async () => {
    const known = { id: "a", name: "A", icon: "", source: { kind: "file" }, opens: ["right"], advisories: [] } as never;
    for (const [pointed, not_now] of [[true, "theirs"], [undefined, ""]] as const) {
      set({ plugin: null });
      focus.mockReturnValue(true);
      act("pointerdown");
      act("pointerup");
      const then = vi.fn(async () => undefined);
      await choosePlugin(known, Object.assign(then, { pointed }), []);
      expect(get().plugin?.phase).toBe("opening");
      onPluginView({ view: "p", plugin: "a", news: "ready", detail: "", busy: null, looks: [] });
      await vi.waitFor(() => expect(then).toHaveBeenCalledWith("p"));
      vi.advanceTimersByTime(5000);
      expect((await show({ depth: 3 })).not_now, String(pointed)).toBe(not_now);
    }
    set({ plugin: null });
  });

  it("keeps what the user is typing in a page that is gone from the window", () => {
    const field = document.querySelector(".toolbar")!.appendChild(document.createElement("input"));
    const end = () => {
      set({ plugin: { id: "a", name: "A", view: "p", phase: "ready", opens: ["right"], at: "right", advisories: [] } as never });
      onPluginView({ view: "p", plugin: "a", news: "ended", detail: "crashed", busy: null, looks: [] });
    };
    const key = (at = "body") => act("keydown", at);
    // the keyboard was in the page, and is in the window by itself now
    end();
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    for (let i = 0; i < 8; i++) {
      expect([key(), key(".plugin-column p")], `${i}`).toEqual([true, true]);
      vi.advanceTimersByTime(300);
    }
    // they stopped
    vi.advanceTimersByTime(600);
    expect(key()).toBe(false);
    // it came here before that was said; to the field it was in last
    window.dispatchEvent(new Event("focus"));
    field.focus();
    end();
    expect(key(".toolbar input")).toBe(true);
    vi.advanceTimersByTime(600);
    // they are typing in the window all along
    end();
    expect(key(".toolbar input")).toBe(false);
    set({ plugin: null });
  });

  it("takes no letters that were meant for the plugin's page when the keyboard comes back by itself", async () => {
    const key = () => act("keydown", "body");
    const open = () => set({ plugin: { id: "a", name: "A", view: "p", phase: "ready", opens: ["right"], at: "right", advisories: [] } as never });
    /** into the page: this one loses the keyboard, and the window stays in front */
    const into = async () => {
      open();
      focus.mockReturnValue(false);
      window.dispatchEvent(new Event("blur"));
      await Promise.resolve();
      await Promise.resolve();
    };
    const back = () => {
      focus.mockReturnValue(true);
      window.dispatchEvent(new Event("focus"));
    };
    // away to another window, where the page has gone or was put away meanwhile, and back
    await into();
    back();
    for (let i = 0; i < 6; i++) {
      expect(key(), `${i}`).toBe(true);
      vi.advanceTimersByTime(300);
    }
    vi.advanceTimersByTime(600);
    expect(key()).toBe(false);
    // only once
    back();
    expect(key()).toBe(false);
    // who clicks here means what is here: the click and what they type then
    await into();
    back();
    expect([act("pointerdown"), act("pointerup"), act("click"), key()]).toEqual([false, false, false, false]);
    // out of the page by a key of the program's, or because something here needs it
    await into();
    takeKeys();
    expect(given).toEqual([false]);
    back();
    expect(key()).toBe(false);
    // it was here when they went to another window
    front = false;
    await into();
    back();
    expect(key()).toBe(false);
    set({ plugin: null });
  });

  it("gives the plugin's page the keyboard when it is in sight, and not when something here is used before", () => {
    document.querySelector(".plugin-column")!.insertAdjacentHTML("beforeend", '<div class="plugin-place" tabindex="0"></div>');
    const field = document.querySelector(".toolbar")!.appendChild(document.createElement("input"));
    const place = document.querySelector<HTMLElement>(".plugin-place")!;
    focus.mockReturnValue(true);
    set({ pluginOnTop: false });
    const go = () => {
      given.length = 0;
      field.blur();
      place.focus();
      giveKeys();
      act("pointerdown", ".plugin-place"); // (that is how they went there)
      act("pointerup");
      expect(given).toEqual([]);
    };
    go();
    inSight();
    expect(given).toEqual([true]);
    // a script puts the focus into a field; the user clicks somewhere, or goes on with the keys; the
    // page is put away
    for (const use of [
      () => field.focus(),
      () => (act("pointerdown"), act("pointerup")),
      () => (vi.advanceTimersByTime(600), act("keydown", "body")),
      () => putAway(),
    ]) {
      go();
      use();
      expect(given).toEqual([false]);
      inSight();
      expect(given).toEqual([false]);
    }
    // what is typed right after is still on its way there
    go();
    act("keydown", "body");
    inSight();
    expect(given).toEqual([true]);
    // it is in sight already; and it has gone there: what happens here later is told by the keyboard
    set({ pluginOnTop: true });
    given.length = 0;
    giveKeys();
    window.dispatchEvent(new Event("blur"));
    act("pointerdown");
    act("pointerup");
    inSight();
    expect(given).toEqual([true]);
    // it is closed before: the next one doesn't get it
    set({ pluginOnTop: false });
    go();
    keysBack();
    inSight();
    expect(given).toEqual([]);
    // put away while it has it
    given.push(true);
    focus.mockReturnValue(false);
    putAway();
    expect(given).toEqual([true, false]);
    set({ pluginOnTop: false });
  });

  it("gets the keyboard back when the page that has it is gone, and leaves it where it is else", () => {
    const end = (here: boolean) => {
      given.length = 0;
      focus.mockReturnValue(here);
      set({ plugin: { id: "a", name: "A", view: "p", phase: "ready", opens: ["right"], at: "right", advisories: [] } as never });
      onPluginView({ view: "p", plugin: "a", news: "ended", detail: "crashed", busy: null, looks: [] });
      return [...given];
    };
    expect([end(false), end(true)]).toEqual([[false], []]);
    set({ plugin: null });
  });

  it("leaves the picture to the user", async () => {
    const why = async (q: Partial<PluginShow> = { depth: 3 }, p = {}) => (await show(q, p)).not_now;
    expect(await why({ depth: 3 }, { hidden: true })).toBe("hidden");
    front = false;
    expect(await why()).toBe("background");
    front = true;
    // on the way to a click
    act("pointermove");
    expect(await why()).toBe("dragging");
    vi.advanceTimersByTime(1600);
    // a click: from now on not, however long ago, until they are back in the plugin
    act("pointerdown");
    act("pointerup");
    vi.advanceTimersByTime(60_000);
    focus.mockReturnValue(true);
    expect(await why()).toBe("theirs");
    act("pointermove", ".plugin-column p");
    expect(await why()).toBe("theirs");
    focus.mockReturnValue(false);
    expect(await why()).toBe("");
    set({ paletteOpen: true });
    expect(await why()).toBe("asking");
    expect(did.calls.filter((c) => c[0] === "set")).toHaveLength(1);
  });

  it("holds off a click that was meant for what was there before", async () => {
    expect(act("click")).toBe(false);
    await show({ depth: 3 });
    expect(act("click")).toBe(true);
    expect(act("keydown")).toBe(true);
    expect(act("click", ".plugin-moved b")).toBe(false); // the way back works at once
    vi.advanceTimersByTime(600);
    expect(act("click")).toBe(false);
  });

  it("goes back to what the user made of it, not further", async () => {
    await show({ depth: 3 });
    vi.advanceTimersByTime(600);
    act("wheel");
    get().views.v1!.state.detail = 9; // theirs
    vi.advanceTimersByTime(31_000);
    await show({ depth: 1 });
    await putBack();
    expect(get().views.v1!.state.detail).toBe(9);
  });

  it("points at a part of the window, and not at one that isn't there", async () => {
    expect(await show({ scan_id: "", point_at: "filter", note: "在这里过滤" })).toMatchObject({ done: ["point_at", "note"] });
    expect(get().pointing).toMatchObject({ at: "filter", note: "在这里过滤", by: { name: "A" } });
    expect(get().moved!.shown).toBe(false); // said once
    act("pointerdown");
    expect(get().pointing).toBeNull();
    vi.advanceTimersByTime(31_000);
    act("pointerup");
    expect((await show({ scan_id: "", point_at: "details" })).not_done).toEqual([{ what: "point_at", why: "not_there" }]);
  });

  it("puts out what was marked with a click in the picture, Esc or the line's ×, and with nothing else", async () => {
    document.querySelector(".picture")!.classList.add("treemap");
    const v = () => get().views.v1!;
    const mark = async () => {
      vi.advanceTimersByTime(31_000);
      expect((await show({ marks: [{ path: "/a", node: 5 }], note: "看这里" })).done).toContain("highlight");
      expect(v().marks).toMatchObject({ places: ["/a"], generation: 3, nodes: [5], by: { id: "a", name: "A" }, note: "看这里" });
      patchView("v1", { noted: true }); // its words stand beside the mark
    };
    const key = (k: string) => noteUser({ type: "keydown", key: k, isTrusted: true, target: document.querySelector(".picture") } as unknown as Event);
    await mark();
    act("pointerdown"); // meant for the picture before: held off
    expect(v().marks).toBeDefined();
    vi.advanceTimersByTime(600);
    act("pointermove");
    act("wheel");
    act("pointerdown", ".toolbar i"); // another visualization, more levels: the marks go along
    key("v");
    expect(v().marks).toBeDefined();
    act("pointerup");
    act("pointerdown");
    expect(v()).toMatchObject({ marks: undefined, noted: undefined, by: { name: "A" } });
    expect(get().moved).toMatchObject({ shown: true, note: "" }); // read there, not said again
    act("pointerup");

    await mark();
    vi.advanceTimersByTime(600);
    key("Escape");
    expect(v().marks).toBeUndefined();

    await mark();
    dismissMoved();
    expect([v().marks, get().moved!.shown]).toEqual([undefined, false]);

    // words that had no room beside the marks are in the line, and stay there
    await mark();
    patchView("v1", { noted: false });
    vi.advanceTimersByTime(600);
    act("pointerdown");
    expect(get().moved!.note).toBe("看这里");
    act("pointerup");
  });

  it("lets no key through that was pressed before the keyboard was here", () => {
    const press = (type: string, timeStamp: number, isTrusted = true) => noteUser({ type, key: "Delete", timeStamp, isTrusted, target: document.querySelector(".picture") } as unknown as Event);
    set({ plugin: { id: "a", name: "A", view: "p" } as never });
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(5000); // (what else holds keys off is over)
    const came = performance.now();
    // the plugin's page had it, and gave it back now
    expect(press("keydown", came - 2500)).toBe(true);
    expect(press("keydown", came + 1)).toBe(false);
    // brought by a press: what was typed right after that is meant for here, though the page heard of the
    // keyboard only later
    window.dispatchEvent(new Event("focus"));
    press("pointerdown", came - 100);
    press("pointerup", came - 90);
    expect(press("keydown", came - 50)).toBe(false);
    expect(press("keydown", came - 150)).toBe(true);
    // it went to the plugin: what comes before it is back wasn't meant for here, however new
    focus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    expect(press("keydown", performance.now())).toBe(true);
    // here, though nobody said so: one key is lost at most
    focus.mockReturnValue(true);
    press("keydown", performance.now() - 5);
    expect(press("keydown", performance.now() + 1)).toBe(false);
    // a clock that has nothing to do with this one; no plugin
    expect(press("keydown", came - 3_600_000)).toBe(false);
    set({ plugin: null });
    expect(press("keydown", came - 150)).toBe(false);
  });

  it("holds the next keys off when the user is back, not when this page got the keyboard behind another window", async () => {
    const press = () => noteUser({ type: "keydown", key: "Delete", timeStamp: performance.now() + 1, isTrusted: true, target: document.querySelector(".picture") } as unknown as Event);
    set({ plugin: { id: "a", name: "A", view: "p" } as never });
    // they type to the plugin, and go to another window
    focus.mockReturnValue(false);
    window.dispatchEvent(new Event("blur"));
    await Promise.resolve();
    front = false;
    // its page is put away meanwhile: this one is told that it has the keyboard, in a window that isn't in front
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(60_000);
    // back, and they type on
    front = true;
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(200);
    expect([press(), press()]).toEqual([true, true]);
    vi.advanceTimersByTime(600); // they stopped, and saw where they are
    expect(press()).toBe(false);
    set({ plugin: null });
  });

  it("leaves the keys alone where the events are on another clock", async () => {
    vi.resetModules();
    const [fresh, store] = [await import("./pluginShow"), await import("./store")];
    const press = (type: string, ago: number) => fresh.noteUser({ type, key: "a", timeStamp: performance.now() - ago, isTrusted: true, target: document.querySelector(".picture") } as unknown as Event);
    store.set({ plugin: { id: "a", name: "A", view: "p" } as never });
    // (what listens here for the focus is the first one's as well)
    press("pointermove", 45_000);
    window.dispatchEvent(new Event("blur"));
    expect(press("keydown", 45_000)).toBe(false);
    press("pointermove", 45_300); // a slow one says nothing
    expect(press("keydown", 45_000)).toBe(false);
    press("pointermove", 3); // the same clock, and it was busy before
    expect(press("keydown", 45_000)).toBe(true);
  });

  it("takes a filter that can't be read away again", async () => {
    expect(await show({ filter: "((" })).toMatchObject({ not_done: [{ what: "filter", why: "" }] });
    expect(get().views.v1).toMatchObject({ filterText: "", filterBy: undefined });
  });
});
