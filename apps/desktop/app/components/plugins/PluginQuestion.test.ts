// @vitest-environment happy-dom
// Who has the keyboard after a question of the program's about a plugin.
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/state/actions", () => ({ call: vi.fn(async () => ({})) }));

import { giveKeys } from "@/state/pluginShow";
import { answerPlugin, onPluginAsk } from "@/state/plugins";
import { set } from "@/state/store";

import PluginQuestion from "./PluginQuestion.vue";

/** What the shell is told while a question comes and is answered. `at`: where the keyboard is then; the
 *  user is in another program's window (`away`), or on the way to the plugin's page (`going`). */
async function asked(at: "window" | "plugin", { away = false, going = false, yes = false } = {}): Promise<boolean[]> {
  const given: boolean[] = [];
  let [front, focused] = [true, true];
  vi.spyOn(document, "hasFocus").mockImplementation(() => front && focused);
  window.sk = { plugins: { focus: (plugin: boolean) => (given.push(plugin), (focused = !plugin)), inFront: async () => front } } as never;
  set({ pluginOnTop: !going, plugin: { id: "a", name: "A", icon: "", source: "file", opens: ["right"], at: "right", width: 320, height: 280, view: "v", phase: "ready", message: "", hidden: false, advisories: [] } });
  window.dispatchEvent(new Event("focus"));
  if (at === "plugin") {
    giveKeys();
    if (!going) window.dispatchEvent(new Event("blur"));
    if (going) focused = true;
  }
  await flushPromises();
  if (away) front = false;
  if (away && at === "window") window.dispatchEvent(new Event("blur"));
  await flushPromises();
  given.length = 0;
  await onPluginAsk({ view: "v", plugin: "a", request: 1, what: "stage", name: "", path: "", scan_id: "", scan: null, stage: { items: [], total: 0 }, show: null, hover: null, front: false } as never);
  const w = mount(PluginQuestion, { props: { request: 1, title: "?", yes: "Yes", no: "No" }, attachTo: document.body });
  await flushPromises();
  expect(given).toEqual([false]);
  front = true;
  set({ pluginOnTop: true });
  await answerPlugin(yes);
  await flushPromises();
  w.unmount();
  return given.slice(1);
}

afterEach(() => {
  vi.restoreAllMocks();
  set({ plugin: null, pluginOnTop: false });
});

it("stays in the window when it was there: a question doesn't bring the user to the plugin", async () => {
  expect(await asked("window")).toEqual([]);
  expect(await asked("window", { yes: true })).toEqual([]);
  expect(await asked("window", { away: true })).toEqual([]);
});

it("goes back to the plugin when they were there, or on the way", async () => {
  expect(await asked("plugin")).toEqual([true]);
  expect(await asked("plugin", { yes: true })).toEqual([true]);
  expect(await asked("plugin", { going: true })).toEqual([true]);
  expect(await asked("plugin", { away: true })).toEqual([true]);
});
