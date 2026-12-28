// @vitest-environment happy-dom
// The security review's attacks on moving a plugin's page (docs/plugins-security-review.md, round 26).
import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { OpenPlugin } from "@/state/plugins";
import { putBeside } from "@/state/plugins";
import { get, resetState, set } from "@/state/store";

import PluginPlacer from "./PluginPlacer.vue";
import PluginResizer from "./PluginResizer.vue";

const open = (p: Partial<OpenPlugin>): void =>
  set({ plugin: { id: "a", name: "A", icon: "", source: "file", opens: ["right", "left", "bottom", "tab"], at: "right", width: 320, height: 280, view: "v", phase: "ready", message: "", hidden: false, advisories: [], ...p } as OpenPlugin });
const at = (w: VueWrapper, type: string, x: number, y: number, more = {}) =>
  w.element.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientX: x, clientY: y, button: 0, pointerId: 1, buttons: 1, ...more }));
let w: VueWrapper;

beforeEach(() => {
  resetState();
  localStorage.clear();
  vi.stubGlobal("window", Object.assign(window, { sk: { plugins: { place: () => undefined, focus: () => undefined, close: () => undefined } } }));
  Element.prototype.setPointerCapture = () => undefined;
  document.body.innerHTML = '<div class="app-main"></div>';
  document.querySelector(".app-main")!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800, right: 1000, bottom: 800 }) as DOMRect;
  open({});
});
afterEach(() => {
  w.unmount();
  vi.unstubAllGlobals();
});
const zones = () => document.querySelectorAll(".plugin-zones").length;

describe("review: a drag that ends oddly", () => {
  it("A the title: the pointer is taken away, and nobody says that it was let go", async () => {
    w = mount(PluginPlacer, { attachTo: document.body });
    at(w, "pointerdown", 900, 10);
    at(w, "pointermove", 100, 400);
    await nextTick();
    expect(zones()).toBe(1);
    at(w, "lostpointercapture", 100, 400);
    await nextTick();
    console.log("A 拖到一半指针被收走，盖在主区域上的那一层还在:", zones() === 1);
    expect(zones()).toBe(0);
  });

  it("B the edge: what the plugin did by itself meanwhile is not the user's wish", async () => {
    w = mount(PluginResizer, { props: { room: { w: 1400, h: 900 }, details: 0 }, attachTo: document.body });
    at(w, "pointerdown", 1080, 400);
    at(w, "pointermove", 100, 400); // all the way: the whole page
    await nextTick();
    expect(get().plugin!.at).toBe("tab");
    putBeside(); // `show`, called by the page while the user still drags
    at(w, "pointerup", 100, 400);
    const kept = JSON.parse(localStorage.getItem("sk.pluginAt") ?? "{}").a?.at;
    console.log("B 用户拖成了整页；插件趁没松手自己挪了一下，记住的是:", kept);
    expect(kept).toBe("tab");
  });
});
