// @vitest-environment happy-dom
// 安全审查第四十二轮：载入不了时写的原因。别的视图、别的插件的不算；当纯文字显示；重开以后不留着（42-03）。
import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import PluginLoading from "./PluginLoading.vue";
import { onPluginView, reopenPlugin } from "@/state/plugins";
import { get, resetState, set } from "@/state/store";

const tell = (news: string, detail = "", view = "v1", plugin = "lenny.a") => onPluginView({ view, plugin, news, detail, busy: null, looks: [] } as never);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
let panel: ReturnType<typeof mount>;

beforeEach(() => {
  vi.useFakeTimers();
  resetState();
  set({ plugin: { id: "lenny.a", name: "插件", view: "v1", phase: "opening", loading: true, at: "right" } as never });
  panel = mount(PluginLoading);
});
afterEach(() => (panel.unmount(), vi.useRealTimers()));

it("别的视图和别的插件说的，不算在它头上", async () => {
  tell("trouble", "别人的", "v0");
  tell("trouble", "别人的", "v1", "lenny.b");
  await pass(6000);
  expect(panel.text()).not.toContain("别人的");
});

it("当纯文字显示，不是标记", async () => {
  tell("trouble", "插件说：<img src=x onerror=alert(1)><b>粗</b>");
  await pass(6000);
  expect(panel.find("[role=alert]").text()).toContain("<img src=x onerror=alert(1)>");
  expect(panel.find("[role=alert] img, [role=alert] b").exists()).toBe(false);
});

it("说过原因以后，按钮还在", async () => {
  tell("trouble", `插件说：${"长".repeat(200)}`);
  await pass(6000);
  expect(panel.findAll("button").map((b) => b.text())).toEqual(["直接显示", "重新打开"]);
  expect(get().plugin?.trouble).toContain("长");
});

it("重新打开以后，上一个页面的原因不留着", async () => {
  tell("trouble", "插件说：上一次的错");
  reopenPlugin();
  set((s) => ({ plugin: { ...s.plugin!, view: "v2" } }));
  await pass(6000);
  expect(panel.text()).not.toContain("上一次的错");
});
