// @vitest-environment happy-dom
// What the user fills in for a plugin (docs/plugins.md, section 7).

import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginInfo } from "@/protocol/generated";

const sent = vi.hoisted(() => ({ calls: [] as [string, Record<string, unknown>][], answers: {} as Record<string, unknown> }));
vi.mock("@/state/actions", () => ({
  call: vi.fn(async (method: string, params: Record<string, unknown>) => {
    sent.calls.push([method, params]);
    return sent.answers[method];
  }),
}));

import PluginFields from "./PluginFields.vue";

const plugin = (p: Partial<PluginInfo> = {}) =>
  ({
    id: "lenny.page",
    code: true,
    endpoints: [{ id: "model", title: "模型", url: "", placeholder: "", fixed: false, reach: "", allowed: true, new: false, suggest: "" }],
    secrets: [{ id: "key", title: "密钥", endpoint: "model", set: false, other_address: false, kept: "", gone: false }],
    settings: [{ key: "n", title: "个数", description: "", kind: "number", value: 3, min: 1, max: 9, options: [] }],
    ...p,
  }) as unknown as PluginInfo;
const page = (p?: Partial<PluginInfo>) => mount(PluginFields, { props: { plugin: plugin(p), busy: false } });
const button = (w: ReturnType<typeof page>, text: string) => w.findAll("button").find((b) => b.text() === text)!;

beforeEach(() => {
  sent.calls = [];
  sent.answers = {};
});

describe("PluginFields", () => {
  it("asks once more about an address in the local network", async () => {
    const w = page();
    await w.find("input[type=url]").setValue("http://192.168.1.2:11434");
    sent.answers["plugin.endpoint"] = { accepted: false, ask_lan: true, problem: "", list: { plugins: [] } };
    await button(w, "使用这个地址").trigger("click");
    await flushPromises();
    expect(sent.calls).toEqual([["plugin.endpoint", { id: "lenny.page", endpoint: "model", url: "http://192.168.1.2:11434", allowed: null, lan: false }]]);
    expect(w.text()).toContain("明文");
    const list = { plugins: [plugin({ endpoints: [{ id: "model", title: "模型", url: "http://192.168.1.2:11434", placeholder: "", fixed: false, reach: "lan", allowed: true, new: false, suggest: "" }] })] };
    sent.answers["plugin.endpoint"] = { accepted: true, ask_lan: false, problem: "", list };
    await button(w, "就用它").trigger("click");
    await flushPromises();
    expect(sent.calls.at(-1)![1]).toMatchObject({ lan: true });
    expect(w.emitted("list")).toEqual([[list]]);
  });

  it("sends a key once and does not keep it on the page", async () => {
    const w = page();
    const key = w.find<HTMLInputElement>("input[type=password]");
    await key.setValue("sk-secret");
    sent.answers["plugin.secret"] = { plugins: [] };
    await button(w, "保存").trigger("click");
    await flushPromises();
    expect(sent.calls).toEqual([["plugin.secret", { id: "lenny.page", secret: "key", value: "sk-secret" }]]);
    expect(key.element.value).toBe("");
  });

  it("says that a key was typed for another address", async () => {
    const w = page({ secrets: [{ id: "key", title: "密钥", endpoint: "model", set: true, other_address: true, kept: "system", gone: false }] });
    expect(w.text()).toContain("现在不会发出去");
    sent.answers["plugin.secret"] = { plugins: [] };
    await button(w, "也发给新地址").trigger("click");
    await flushPromises();
    expect(sent.calls).toEqual([["plugin.secret", { id: "lenny.page", secret: "key", value: null }]]);
  });

  it("keeps a number within its limits", async () => {
    const w = page();
    sent.answers["plugin.setting"] = { plugins: [] };
    await w.find("input[type=number]").setValue("50");
    await flushPromises();
    expect(sent.calls).toEqual([["plugin.setting", { id: "lenny.page", key: "n", value: 9 }]]);
  });

  it("switches one of the author's addresses, and offers one on this computer", async () => {
    const base = { title: "x", placeholder: "", reach: "", new: false };
    const w = page({ endpoints: [{ ...base, id: "far", url: "https://far.example", fixed: true, allowed: false, suggest: "" }, { ...base, id: "near", url: "", fixed: false, allowed: false, suggest: "http://127.0.0.1:11434" }] });
    expect(w.text()).toContain("没有勾上，插件到不了这里");
    sent.answers["plugin.endpoint"] = { accepted: true, ask_lan: false, problem: "", list: { plugins: [] } };
    await w.find('[role="switch"]').trigger("click");
    await flushPromises();
    expect(sent.calls.at(-1)).toEqual(["plugin.endpoint", { id: "lenny.page", endpoint: "far", url: "", allowed: true, lan: false }]);
    // nothing is filled in by itself
    expect(w.find<HTMLInputElement>("input[type=url]").element.value).toBe("");
    await button(w, "用 http://127.0.0.1:11434").trigger("click");
    await flushPromises();
    expect(sent.calls.at(-1)).toEqual(["plugin.endpoint", { id: "lenny.page", endpoint: "near", url: "http://127.0.0.1:11434", allowed: null, lan: false }]);
  });
});
