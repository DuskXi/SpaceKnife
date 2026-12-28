// @vitest-environment happy-dom
// The open plugin (state/plugins.ts): one view for one panel, whatever comes in between.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginViewEvent } from "@/protocol/generated";

const { shell } = vi.hoisted(() => ({ shell: { opened: [] as string[], closed: [] as [string, boolean][], focus: [] as boolean[], answer: null as null | ((v: string) => void), fail: null as null | ((e: Error) => void) } }));
vi.mock("@/state/actions", () => ({ call: vi.fn(async () => ({ plugins: [] })) }));

import { closePlugin, makeView, onPluginView, openPlugin, reopenPlugin } from "./plugins";
import { get, set } from "./store";

const source = { kind: "file" as const, url: "", path: "", tag: "", commit: "", verified: false };
const open = (id = "lenny.a") => openPlugin({ id, name: id, icon: "", source });
const place = { x: 1, y: 2, width: 300, height: 400 };
const make = () => makeView(place, "#ffffff");
const tell = (e: Partial<PluginViewEvent>) => onPluginView({ view: "v1", plugin: "lenny.a", news: "ready", detail: "", ...e });
const settle = () => new Promise((r) => setTimeout(r));

beforeEach(() => {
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
  set({ plugin: null, paletteOpen: false });
});
afterEach(() => vi.unstubAllGlobals());

describe("the open plugin", () => {
  it("makes one view, however often the panel moves meanwhile", async () => {
    open();
    void make();
    void make();
    expect(shell.opened).toEqual(["lenny.a"]);
    tell({}); // the page may be up before the shell's answer is here
    shell.answer!("v1");
    await settle();
    expect(get().plugin).toMatchObject({ view: "v1", phase: "ready" });
    void make();
    expect(shell.opened).toHaveLength(1);
  });

  it("closes a view that is no longer wanted when it comes", async () => {
    open();
    void make();
    closePlugin();
    shell.answer!("v1");
    await settle();
    expect(shell.closed).toEqual([["v1", false]]);
    expect(get().plugin).toBeNull();
  });

  it("says why it stopped, and opens again", async () => {
    open();
    void make();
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
});
