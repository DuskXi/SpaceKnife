// @vitest-environment happy-dom
// The place of a plugin's own web view: hidden while something lies over it, with a picture of the
// page there, so that nothing goes blank (docs/plugins.md, section 2.1).

import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import { get, resetState, set } from "@/state/store";

import PluginPanel from "./PluginPanel.vue";

const shell = { placed: [] as boolean[], pictures: 0, answer: null as null | ((url: string) => void) };
const RECTS: Record<string, [number, number, number, number]> = { "plugin-place": [900, 100, 300, 600], "plugin-column": [890, 40, 310, 660], "ctxmenu": [700, 200, 272, 300], menu: [100, 200, 272, 300] };
let panel: VueWrapper;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const over = (cls: string): HTMLElement => document.body.appendChild(Object.assign(document.createElement("div"), { className: cls }));
const still = () => panel.find(".plugin-still").exists();

beforeEach(async () => {
  resetState();
  document.body.innerHTML = "";
  Object.assign(shell, { placed: [], pictures: 0, answer: null });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [x, y, width, height] = RECTS[[...this.classList].find((c) => RECTS[c]) ?? ""] ?? [0, 0, 0, 0];
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON: () => ({}) };
  });
  vi.spyOn(Image.prototype, "decode").mockResolvedValue(undefined);
  window.sk = { plugins: { picture: () => (shell.pictures++, new Promise((ok) => (shell.answer = ok))), place: (_: object, visible: boolean) => shell.placed.push(visible), focus: () => undefined } } as never;
  set({ plugin: { id: "lenny.a", name: "A", icon: "", source: "file", opens: ["right", "tab"], at: "right", width: 320, height: 280, view: "v1", phase: "ready", message: "", hidden: false, advisories: [] } });
  panel = mount(PluginPanel, { attachTo: document.body });
  await wait(50);
});
afterEach(() => {
  panel.unmount();
  vi.restoreAllMocks();
});

// docs/plugins.md, section 8.9: the name is cut off in a narrow column, this isn't
it("says beside the name that nobody has looked at what runs, while it is being written", async () => {
  const badge = () => panel.find(".set-badge").text();
  expect(badge()).toBe("插件 · 第三方，未经审核");
  set({ plugin: { ...get().plugin!, developing: true } });
  await wait(20);
  expect(badge()).toBe("插件 · 开发中，未经审核");
});

describe("the place of a plugin's view", () => {
  it("shows a picture of the page while something lies over it, and the page again after that", async () => {
    expect(shell.placed).toEqual([true]);
    const menu = over("ctxmenu");
    await wait(50);
    expect([shell.placed, shell.pictures]).toEqual([[true], 1]); // nothing goes before it is there
    shell.answer!("data:image/jpeg;base64,AA==");
    await wait(60);
    expect([shell.placed, still()]).toEqual([[true, false], true]);
    menu.remove();
    await wait(60);
    expect([shell.placed.at(-1), still()]).toEqual([true, true]);
    await wait(350);
    expect(still()).toBe(false);
  });

  it("doesn't wait for a page that draws nothing", async () => {
    over("ctxmenu");
    await wait(300);
    expect([shell.placed, still()]).toEqual([[true, false], false]);
    shell.answer!("data:image/jpeg;base64,AA==");
    await wait(50);
    expect(still()).toBe(false);
  });

  it("leaves it alone when what lay over it is gone before the picture is there", async () => {
    const menu = over("ctxmenu");
    await wait(50);
    menu.remove();
    await wait(50);
    shell.answer!("data:image/jpeg;base64,AA==");
    await wait(300);
    expect([shell.placed, still()]).toEqual([[true], false]);
  });

  it("has nothing to do with what is beside it", async () => {
    over("menu");
    await wait(60);
    expect([shell.placed, shell.pictures]).toEqual([[true], 0]);
  });

  it("tells the rest of the window how much room is left", async () => {
    const room = () => document.documentElement.style.getPropertyValue("--sk-off-right");
    expect(room()).toBe(`${window.innerWidth - 890}px`);
    set({ plugin: { ...get().plugin!, hidden: true } });
    await nextTick();
    await wait(50);
    expect(room()).toBe("0px");
  });
});
