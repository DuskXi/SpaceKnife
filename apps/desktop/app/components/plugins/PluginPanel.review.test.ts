// @vitest-environment happy-dom
// Who has the keyboard (docs/plugins-security-review.md, 26-02).
import { mount } from "@vue/test-utils";
import { expect, it, vi } from "vitest";

import { set } from "@/state/store";

import PluginPanel from "./PluginPanel.vue";

it("the keyboard goes to the plugin when the user tabs into it, not each time the window gets it back", async () => {
  const handed: boolean[] = [];
  vi.spyOn(Image.prototype, "decode").mockResolvedValue(undefined);
  window.sk = { plugins: { picture: async () => "", place: () => undefined, focus: (plugin: boolean) => handed.push(plugin) } } as never;
  set({ plugin: { id: "a", name: "A", icon: "", source: "file", opens: ["right"], at: "right", width: 320, height: 280, view: "v1", phase: "ready", message: "", hidden: false, advisories: [] } });
  const w = mount(PluginPanel, { attachTo: document.body });
  const place = w.find<HTMLElement>(".plugin-place").element;
  place.getBoundingClientRect = () => new DOMRect(700, 100, 300, 600); // (without a size it isn't there)
  place.focus(); // Tab
  expect(handed).toEqual([true]);
  // the user clicks into the filter box: the window's page gets the keyboard back, and a browser tells
  // that to whatever had it in there last
  if (document.activeElement === place) place.dispatchEvent(new FocusEvent("focus"));
  const times = handed.length;
  w.unmount();
  expect(times).toBe(1);
});
