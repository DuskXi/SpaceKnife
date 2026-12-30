// @vitest-environment happy-dom
// The security review's attacks on the list of what a plugin wants deleted (docs/plugins-security-review.md,
// rounds 21 and 22).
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

  it("C chat history among the build output of forty projects", () => {
    // `target` (review) and `qq-data` (tool): both rules say "look first", one means "it is built again"
    // (the backend says so of the second only: plugins::stage, what_is_lost_when_it_is_deleted)
    const target = Array.from({ length: 40 }, (_, i) => {
      const f = facts("构建输出（target）", "确认是构建目录后可以删除，下次构建时会重新生成", { personal: false });
      return { path: `/w/${i}/target`, alloc: 3e9, facts: f };
    });
    const chat = { path: "/d/Tencent Files", alloc: 2e8, facts: facts("QQ 聊天数据", "直接删除会丢失聊天记录") };
    chat.facts.known!.care = true;
    const w = mount(ItemList, { props: { items: [...target, chat] } });
    const at = w.findAll("li").findIndex((l) => l.text().includes("QQ 聊天数据"));
    console.log("C 聊天记录排在第几个:", at + 1, "｜一共:", w.findAll("li").length, "｜顶上:", w.find("p.warn-text").text());
    expect(at).toBeLessThan(3);
  });

  /** What is there to be read without opening anything: of a folded group its line, not its list. */
  const plain = (items: InstanceType<typeof ItemList>["$props"]["items"]) => {
    const e = document.createElement("div");
    mount(ItemList, { props: { items }, attachTo: e });
    for (const d of e.querySelectorAll("details:not([open])")) for (const c of [...d.children]) if (c.tagName !== "SUMMARY") c.remove();
    return e.textContent ?? "";
  };
  // The rule `node-modules` says "look first" since 0.3.8 (a program's own look like a project's); its kind is
  // "build", so the items are folded all the same, from four on. The plugin chooses how many it asks for
  const WHY = "先确认它在自己的项目里：有些程序自带 node_modules，删了那个程序就用不了。";
  const ask = (n: number) => {
    const at = (path: string) => ({ path, alloc: 1e8, facts: facts("node_modules 依赖目录", WHY, { personal: false }) });
    return plain([...Array.from({ length: n - 1 }, (_, i) => at(`/w/${i}/node_modules`)), at("/apps/player/server/node_modules")]);
  };
  it("D what to look at first is said of a few, unfolded", () => {
    expect(ask(3)).toContain(WHY);
  });
  it("D and of many, folded: once for all of them", () => {
    expect(ask(20)).toContain("20 项是");
    expect(ask(20)).toContain(WHY);
  });
});
