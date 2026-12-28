// @vitest-environment happy-dom
// What is told of a plugin comes from outside: in the panel it is a line until the user asks for
// more, and the buttons are never in the part that scrolls (docs/plugins-security-review.md, 11-01).

import { mount } from "@vue/test-utils";
import { expect, it } from "vitest";

import PluginAdvisories from "./PluginAdvisories.vue";

const long = { entry: 1, date: "2026-12-28", reason: "长".repeat(400), advice: "长".repeat(400), mark: "1-a", seen: false, more: 0 };

it("is a line in the panel, however long the text", async () => {
  const w = mount(PluginAdvisories, { props: { advisories: [long, { ...long, entry: 2, mark: "2-a" }], brief: true }, slots: { default: "<button>知道了</button>" } });
  expect(w.find(".plugin-advisory-line").exists()).toBe(true);
  expect(w.find(".plugin-advisory-texts").exists()).toBe(false);
  await w.find('[aria-expanded="false"]').trigger("click");
  const texts = w.find(".plugin-advisory-texts");
  expect(texts.text()).toContain("第 2 条");
  expect(texts.find("button").exists()).toBe(false);
  expect(w.findAll("button").map((b) => b.text())).toEqual(["收起", "知道了"]);
});
