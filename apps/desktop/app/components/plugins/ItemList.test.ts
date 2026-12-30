// @vitest-environment happy-dom
import { mount } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { ItemFacts } from "@/protocol/generated";

import ItemList from "./ItemList.vue";

const FIRST = "先确认它在自己的项目里：有些程序自带 node_modules。";
const item = (path: string, title: string, reason: string, known = {}) => ({
  path, alloc: 1e8,
  facts: {
    files: 9, latest_mtime: 0, classes: [], personal: false, as_of: Date.now() / 1000,
    known: { title, reason, keep: false, care: false, doubtful: false, inside: "", ...known },
  } as ItemFacts,
});
const list = (items: ReturnType<typeof item>[]) => mount(ItemList, { props: { items } });
const why = (w: ReturnType<typeof list>) => w.findAll(".plugin-question-why").map((x) => x.findAll("span").map((s) => s.text()));

describe("what is folded together says once what the rule says", () => {
  const modules = [0, 1, 2, 3].map((i) => item(`/w/${i}/node_modules`, "node_modules 依赖目录", FIRST));

  it("without unfolding it, and not as a warning of each", () => {
    const w = list([...modules, item("/c", "npm 缓存", "要重新下载。"), item("/d", "没有说明的", "")]);
    expect(w.findAll("details").map((d) => d.attributes("open"))).toEqual([undefined, undefined, undefined]);
    expect(why(w)).toEqual([[FIRST], ["要重新下载。"]]);
    // it lies outside what is folded away, right below its own line
    expect(w.findAll("details .plugin-question-why")).toHaveLength(0);
    expect(w.findAll("details")[0]!.element.nextElementSibling?.textContent).toBe(FIRST);
    expect(w.find(".warn-text").exists()).toBe(false);
  });

  it("all of it, when two rules have the same title", () => {
    const w = list([...modules, item("/x", "node_modules 依赖目录", "另一条规则的说明。")]);
    expect(why(w)).toEqual([[FIRST, "另一条规则的说明。"]]);
  });

  it("only while it is folded: unfolded, every item says it", () => {
    const w = list(modules.slice(0, 2));
    expect(w.find("details").attributes("open")).toBeDefined();
    expect(w.findAll("li").every((l) => l.text().includes(FIRST))).toBe(true);
    const css = readFileSync(join(import.meta.dirname, "../../styles/app.css"), "utf8");
    expect(css).toMatch(/\.plugin-question-group\[open\] \+ \.plugin-question-why \{ display: none; \}/);
  });
});
