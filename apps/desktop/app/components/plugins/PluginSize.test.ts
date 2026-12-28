// @vitest-environment happy-dom
// The user drags a plugin's page: its edge makes it larger, up to the whole page and back; its title
// takes it to another place (docs/plugins.md, section 5.3).

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import { get, resetState, set } from "@/state/store";

import PluginPlacer from "./PluginPlacer.vue";
import PluginResizer from "./PluginResizer.vue";

const room = { w: 1000, h: 1000 };
const show = (at: "left" | "right" | "bottom" | "tab", more: object = {}) =>
  set({ plugin: { id: "lenny.a", name: "A", icon: "", source: "file", opens: ["left", "right", "bottom", "tab"], at, width: 400, height: 300, view: "v", phase: "ready", message: "", hidden: false, advisories: [], ...more } });
const kept = () => JSON.parse(localStorage.getItem("sk.pluginAt") ?? "{}")["lenny.a"];

beforeEach(() => {
  resetState();
  localStorage.clear();
  document.body.innerHTML = "";
  HTMLElement.prototype.setPointerCapture = vi.fn();
  window.sk = { plugins: { close: () => undefined } } as never;
});
afterEach(() => vi.restoreAllMocks());

describe("the edge of a plugin's column", () => {
  const drag = async (at: "left" | "right" | "bottom", to: { x?: number; y?: number }[]) => {
    show(at);
    const w = mount(PluginResizer, { props: { room, details: 0 } });
    await w.find(".col-resizer").trigger("pointerdown", { button: 0, clientX: 500, clientY: 500 });
    const seen = [];
    for (const p of to) {
      await w.find(".col-resizer").trigger("pointermove", { clientX: p.x ?? 500, clientY: p.y ?? 500 });
      seen.push([get().plugin!.at, get().plugin!.width, get().plugin!.height]);
    }
    await w.find(".col-resizer").trigger("pointerup");
    return seen;
  };

  it("makes it wider from either side, as far as the picture stays to be seen", async () => {
    expect(await drag("right", [{ x: 400 }, { x: 200 }, { x: 900 }])).toEqual([["right", 500, 300], ["right", 672, 300], ["right", 280, 300]]);
    expect(kept()).toEqual({ at: "right", width: 280, height: 300 });
    expect(await drag("left", [{ x: 600 }])).toEqual([["left", 500, 300]]);
    expect(await drag("bottom", [{ y: 400 }])).toEqual([["bottom", 400, 400]]);
  });

  it("becomes the whole page at the end, and goes back while it is held", async () => {
    expect(await drag("right", [{ x: 40 }, { x: 300 }, { x: 40 }])).toEqual([["tab", 400, 300], ["right", 600, 300], ["tab", 600, 300]]);
    expect(kept().at).toBe("tab");
  });

  it("answers the keyboard and goes back to the usual size", async () => {
    show("left");
    const w = mount(PluginResizer, { props: { room, details: 0 } });
    const edge = w.find(".col-resizer");
    await edge.trigger("keydown", { key: "ArrowRight" });
    expect(get().plugin!.width).toBe(416);
    await edge.trigger("keydown", { key: "End" });
    expect(get().plugin!.width).toBe(672);
    await edge.trigger("dblclick");
    expect([get().plugin!.width, kept().width]).toEqual([320, 320]);
  });
});

describe("the title of a plugin's page", () => {
  it("is dragged to another place", async () => {
    show("right");
    document.body.innerHTML = '<div class="app-main"></div>';
    vi.spyOn(document.querySelector(".app-main")!, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 1000, height: 1000 } as DOMRect);
    const w = mount(PluginPlacer, { slots: { default: "<button>x</button>" } });
    const title = w.find(".plugin-placer");
    const go = async (x: number, y: number) => {
      await title.trigger("pointerdown", { button: 0, clientX: 800, clientY: 10 });
      await title.trigger("pointermove", { clientX: x, clientY: y });
      await nextTick();
      const over = document.querySelector(".plugin-zone.on")?.textContent;
      await title.trigger("pointerup");
      return [over, get().plugin!.at];
    };
    expect(await go(802, 11)).toEqual([undefined, "right"]); // a click
    expect(await go(100, 500)).toEqual(["左栏", "left"]);
    expect(await go(500, 900)).toEqual(["底部", "bottom"]);
    expect(await go(500, 300)).toEqual(["整页", "tab"]);
    expect(document.querySelector(".plugin-zones")).toBeNull();
    // Esc, and its buttons, move nothing
    await title.trigger("pointerdown", { button: 0, clientX: 800, clientY: 10 });
    await title.trigger("pointermove", { clientX: 100, clientY: 500 });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await title.trigger("pointerup");
    await w.find("button").trigger("pointerdown", { button: 0, clientX: 800, clientY: 10 });
    await title.trigger("pointermove", { clientX: 100, clientY: 500 });
    await title.trigger("pointerup");
    expect(get().plugin!.at).toBe("tab");
  });
});
