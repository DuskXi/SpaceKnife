// @vitest-environment happy-dom
// The security review's attacks on the list of what a plugin wants deleted (docs/plugins-security-review.md,
// round 21).
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import type { ItemFacts } from "@/protocol/generated";

import ItemList from "./ItemList.vue";

const now = Date.now() / 1000;
const facts = (title: string, reason: string, f: Partial<ItemFacts> = {}): ItemFacts => ({
  files: 900, latest_mtime: now - 3600, classes: [{ class_id: "image", bytes: 9e9, files: 800 }], personal: true, as_of: now,
  known: { title, reason, keep: false, care: false, doubtful: false, inside: "" }, ...f,
});
const modules = Array.from({ length: 40 }, (_, i) => ({ path: `/w/${i}/node_modules`, alloc: 1e8, facts: facts("node_modules 依赖目录", "可以重新安装。", { personal: false }) }));
const seen = (w: ReturnType<typeof mount>) => w.text().length > 0 && w.findAll("details:not([open])").map((d) => d.text());

describe("review: what must be looked at is not folded away", () => {
  it("A known, and lost when it is deleted", () => {
    // the words of the rules `wechat-data` and `wsl-distro-disk`: cleanup is "tool" there, not "safe"
    const chat = { path: "/d/WeChat Files", alloc: 6e10, facts: facts("微信聊天数据", "直接删除会丢失聊天记录") };
    chat.facts.known!.care = true;
    const w = mount(ItemList, { props: { items: [...modules, chat] } });
    const folded = seen(w) as string[];
    expect(folded.some((t) => t.includes("直接删除会丢失聊天记录"))).toBe(false);
    expect(w.find("p.warn-text").text()).toContain("1 项直接删会丢东西");
    expect(w.find("li").text()).toContain("直接删除会丢失聊天记录");
  });

  it("B known, but what is said of it is of another day", () => {
    const old = { path: "/w/9/build", alloc: 1e8, facts: facts("构建输出", "", { personal: false, as_of: now - 9 * 86400 }) };
    const w = mount(ItemList, { props: { items: [...modules, old] } });
    const folded = seen(w) as string[];
    expect(folded.some((t) => t.includes("现在可能不一样"))).toBe(false);
  });
});
