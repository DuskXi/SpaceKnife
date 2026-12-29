// @vitest-environment happy-dom
// The command palette: rows from palette.query, the highlight under the arrow keys, Enter runs the
// highlighted row (or, typed ahead of the answer, the first runnable row once it arrives), Tab
// completes, Esc closes.

import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PaletteCommand, PaletteResult } from "@/protocol/generated";
import { get, resetState, set } from "@/state/store";

const query = vi.fn<(text: string) => PaletteResult>();
const runCommand = vi.fn(async (_id: string) => {});
const lit = vi.fn(async (_p: object) => ({ generation: 1, nodes: [3], inside: [], levels: 3, outside: 0, missing: 0, total: 1, seen: 1 }));

vi.mock("@/state/actions", async (orig) => ({
  ...(await orig<typeof import("@/state/actions")>()),
  cancellable: (method: string, params: { text: string }) => ({
    promise: method === "palette.query" ? Promise.resolve(query(params.text)) : Promise.resolve(null),
    cancel: () => {},
  }),
  call: (method: string, params: object) => (method === "view.lit" ? lit(params) : Promise.resolve({})),
}));
vi.mock("@/state/commands", async (orig) => ({
  ...(await orig<typeof import("@/state/commands")>()),
  runCommand: (id: string) => runCommand(id),
}));

const { default: Palette } = await import("./Palette.vue");

const cmd = (id: string, name: string, enabled = true): PaletteCommand => ({ id, name, enabled, hits: [], icon: "", keys: [], more: false, status: "" });
const answer = (text: string, commands: PaletteCommand[]): PaletteResult => ({ text, commands, direct: [], recent: [], paths: false, seed: null });

describe("Palette", () => {
  beforeEach(() => {
    resetState();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    query.mockImplementation((text) => answer(text, [cmd("a", "Alpha", false), cmd("b", "Beta"), cmd("c", "Gamma")]));
  });
  afterEach(() => {
    vi.useRealTimers();
    runCommand.mockClear();
  });

  async function open() {
    set({ paletteOpen: true });
    const w = mount(Palette, { attachTo: document.body });
    await flushPromises();
    return w;
  }

  it("is there only while open", async () => {
    const w = mount(Palette);
    expect(w.find(".palette").exists()).toBe(false);
    w.unmount();
  });

  it("highlights the first runnable row and moves with the arrows", async () => {
    const w = await open();
    const input = w.find("input");
    expect(w.findAll(".pal-row").map((r) => r.attributes("aria-label"))).toEqual(["Alpha", "Beta", "Gamma"]);
    // Alpha is disabled: Beta is highlighted first
    expect(input.attributes("aria-activedescendant")).toBe("pal-1");
    await input.trigger("keydown", { key: "ArrowDown" });
    expect(input.attributes("aria-activedescendant")).toBe("pal-2");
    await input.trigger("keydown", { key: "ArrowDown" }); // wraps
    expect(input.attributes("aria-activedescendant")).toBe("pal-0");
    await input.trigger("keydown", { key: "ArrowUp" });
    expect(w.find(".pal-row.on").attributes("aria-label")).toBe("Gamma");
    w.unmount();
  });

  it("runs the highlighted row on Enter and closes", async () => {
    const w = await open();
    await w.find("input").trigger("keydown", { key: "Enter" });
    expect(get().paletteOpen).toBe(false);
    vi.runAllTimers();
    expect(runCommand).toHaveBeenCalledWith("b");
    w.unmount();
  });

  it("waits for the answer to the current input before Enter runs", async () => {
    const w = await open();
    const input = w.find("input");
    query.mockImplementation((text) => answer(text, [cmd("g", "Gamma")]));
    (input.element as HTMLInputElement).value = "gam";
    await input.trigger("input");
    // the rows on screen still answer "": Enter waits
    await input.trigger("keydown", { key: "Enter" });
    expect(runCommand).not.toHaveBeenCalled();
    await flushPromises();
    vi.runAllTimers();
    expect(runCommand).toHaveBeenCalledWith("g");
    w.unmount();
  });

  it("shows in the picture what a filter would leave and where a place is, once the typing rests, and lets go when it closes", async () => {
    vi.useFakeTimers();
    const frame = { info: { seq: 1, generation: 1 } };
    set({ tabs: [{ id: "t", kind: "scan", scanId: "s1", viewIds: ["v1"], focusedPane: 0, title: "" }] as never, active: "t", views: { v1: { state: { scan_id: "s1" }, frame, info: frame.info } } as never, settings: { values: {} } as never });
    const direct = (text: string, valid = true) => ({ kind: "filter", text, syntax: "skf", valid, diagnostics: [], tokens: [], node: null, state: null, alloc: null, complete: null, is_dir: false });
    const recent = { kind: "jump", text: "C:\\a", exists: true, node: 7, syntax: "skf", hits: [], tokens: [], alloc: 1, is_dir: true };
    query.mockImplementation((text) => ({ ...answer(text, []), direct: text ? [direct(text, text !== ">")] : [], recent: [recent] }) as never);
    const w = await open();
    const input = w.find("input");
    const hint = () => get().views.v1!.hint;
    await vi.advanceTimersByTimeAsync(2000);
    expect(lit).not.toHaveBeenCalled(); // only opened: the first row is nobody's choice yet
    for (const text of [">", ">1", ">1gb"]) {
      (input.element as HTMLInputElement).value = text;
      await input.trigger("input");
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(lit).not.toHaveBeenCalled(); // still typing
    await vi.advanceTimersByTimeAsync(400);
    expect(lit.mock.calls).toEqual([[expect.objectContaining({ filter: ">1gb", syntax: "skf" })]]);
    expect([hint()?.nodes, w.find(".scrim").classes()]).toEqual([[3], ["scrim", "thin"]]);
    await input.trigger("keydown", { key: "ArrowDown" });
    await vi.advanceTimersByTimeAsync(400);
    expect(lit).toHaveBeenLastCalledWith(expect.objectContaining({ nodes: [7], filter: null }));
    await input.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(hint()).toBeUndefined();
    w.unmount();
  });

  it("completes a command's name with Tab and closes on Esc", async () => {
    const w = await open();
    const input = w.find("input");
    await input.trigger("keydown", { key: "Tab" });
    expect((input.element as HTMLInputElement).value).toBe("Beta");
    await input.trigger("keydown", { key: "Escape" });
    expect(get().paletteOpen).toBe(false);
    w.unmount();
  });
});
