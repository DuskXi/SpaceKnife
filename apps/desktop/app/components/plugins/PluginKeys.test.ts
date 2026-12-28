// @vitest-environment happy-dom
// Where keys are kept is said before one is saved, and what each way means before it is chosen
// (docs/plugins.md, section 7.3).

import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vitest";

import type { PluginKeys as Keys } from "@/protocol/generated";

const sent = vi.hoisted(() => ({ calls: [] as [string, unknown][], answer: {} as unknown }));
vi.mock("@/state/actions", () => ({
  call: vi.fn(async (method: string, params: unknown) => {
    sent.calls.push([method, params]);
    if (sent.answer instanceof Error) throw sent.answer;
    return sent.answer;
  }),
}));

import PluginKeys from "./PluginKeys.vue";

const keys = (k: Partial<Keys> = {}): Keys => ({ offers: ["system", "sealed", "file", "memory"], place: "system", no_system: "", sealed: false, locked: false, portable: true, ...k });
const show = (k: Keys) => mount(PluginKeys, { props: { keys: k, busy: false } });
const button = (w: ReturnType<typeof show>, text: string) => w.findAll("button").find((b) => b.text().includes(text));

beforeEach(() => {
  sent.calls = [];
  sent.answer = { plugins: [] };
});

it("says where they are, and what another way means before it is used", async () => {
  const w = show(keys());
  expect(w.text()).toContain("不跟着文件夹走");
  expect(button(w, "改成这样存")).toBeUndefined();
  await w.find("select").setValue("file");
  expect(w.text()).toContain("拿到这个文件夹的人就能用你的密钥");
  expect(sent.calls).toEqual([]);
  await button(w, "改成这样存")!.trigger("click");
  expect(sent.calls).toEqual([["plugin.keys", { place: "file", passphrase: "" }]]);
  await flushPromises();
  expect(w.emitted("list")).toHaveLength(1);
});

it("takes a new passphrase twice, and says that a forgotten one is lost", async () => {
  const w = show(keys());
  await w.find("select").setValue("sealed");
  expect(w.text()).toContain("找不回来");
  const [one, two] = w.findAll('input[type="password"]');
  await one!.setValue("offen sesam");
  await two!.setValue("offen sesan");
  expect(w.text()).toContain("两次输入的不一样");
  expect(button(w, "改成这样存")!.attributes("disabled")).toBe("");
  await two!.setValue("offen sesam");
  await button(w, "改成这样存")!.trigger("click");
  expect(sent.calls).toEqual([["plugin.keys", { place: "sealed", passphrase: "offen sesam" }]]);
  await flushPromises();
  expect((one!.element as HTMLInputElement).value).toBe("");
});

it("asks for the one there is, and tells a wrong one", async () => {
  const w = show(keys({ place: "sealed", sealed: true, locked: true }));
  expect(w.findAll('input[type="password"]')).toHaveLength(1);
  sent.answer = new Error("口令不对");
  await w.find("input").setValue("x");
  await button(w, "解锁")!.trigger("click");
  await flushPromises();
  expect(w.find('[role="alert"]').text()).toBe("口令不对");
  expect(w.emitted("list")).toBeUndefined();
  sent.answer = { plugins: [] };
  await button(w, "忘了口令")!.trigger("click");
  await button(w, "确定")!.trigger("click");
  expect(sent.calls.at(-1)).toEqual(["plugin.forget_keys", { sealed_only: true }]);
});

it("has nothing to choose where there is one way, and says why the system's can't be used", () => {
  const w = show(keys({ offers: ["system"], portable: false }));
  expect(w.find("select").exists()).toBe(false);
  expect(show(keys({ offers: ["sealed", "file", "memory"], place: "memory", no_system: "no store here" })).text()).toContain("no store here");
});
