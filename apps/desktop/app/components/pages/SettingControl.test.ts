// @vitest-environment happy-dom
// A text setting that is empty is shown empty: Vue turned "" into `true` (the tags' names showed
// "true").

import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";

import type { SettingMeta } from "@/protocol/generated";

import SettingControl from "./SettingControl.vue";

const meta = (key: string, control: SettingMeta["control"]) => ({ key, control, name: "名字", options: [], enabled: true, reason: "" }) as unknown as SettingMeta;

it("shows an empty text as empty, and saves what is typed", async () => {
  const w = mount(SettingControl, { props: { meta: meta("tags.name_red", "text"), value: "", disabled: false, describedBy: "d" } });
  const input = w.find("input");
  expect(input.element.value).toBe("");
  await input.trigger("blur");
  expect(w.emitted("save")).toBeUndefined();
  await input.setValue(" 要删的 ");
  await input.trigger("blur");
  expect(w.emitted("save")).toEqual([["要删的"]]);
});

it("still tells a switch that is off from one that is on", () => {
  for (const value of [true, false]) {
    const w = mount(SettingControl, { props: { meta: meta("plugins.enabled", "switch"), value, disabled: false, describedBy: "d" } });
    expect(w.find("button").attributes("aria-checked")).toBe(String(value));
  }
});
