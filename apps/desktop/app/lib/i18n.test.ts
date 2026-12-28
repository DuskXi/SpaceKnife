import { afterEach, describe, expect, it } from "vitest";

import { byLang, englishCatalog, fillParts, getLang, setLang, t } from "./i18n";
import { matchedParts } from "./scanPage";

afterEach(() => setLang("zh-CN"));

describe("i18n", () => {
  it("returns the Chinese source text by default (tests run in Chinese)", () => {
    expect(getLang()).toBe("zh-CN");
    expect(t("可用空间")).toBe("可用空间");
    expect(t("已导出 {n} 项", { n: 3 })).toBe("已导出 3 项");
  });

  it("switches to English and fills placeholders", () => {
    const en = englishCatalog();
    expect(Object.keys(en).length).toBeGreaterThan(500); // every area's catalog was loaded
    const [zh, english] = Object.entries(en).find(([k, v]) => /\{\w+\}/.test(k) && !v.includes("|")) ?? ["", ""];
    expect(zh).not.toBe("");
    setLang("en");
    const fields = Object.fromEntries([...zh.matchAll(/\{(\w+)\}/g)].map((m) => [m[1]!, "X"]));
    expect(t(zh, fields)).toBe(english.replace(/\{(\w+)\}/g, "X"));
    expect(t("这一句没有英文")).toBe("这一句没有英文"); // missing: the source text
    expect(byLang("中", "en")).toBe("en");
  });

  it("says «1 item», not «1 items», in English (#1)", () => {
    const text = (files: string | number, dirs: string | number) => t("{files} 个文件 · {dirs} 个文件夹", { files, dirs });
    expect(text(1, 1)).toBe("1 个文件 · 1 个文件夹");
    setLang("en");
    expect(text(1, 1)).toBe("1 file · 1 folder");
    expect(text("1", "1,204")).toBe("1 file · 1,204 folders"); // numbers already written out
    expect(text(0, 21)).toBe("0 files · 21 folders");
    expect(t("{n} 项")).toBe("{n|# item|# items}"); // nothing to fill in: as it is
    expect(t("隐藏设置里列出的 {n} 个文件夹（H）", { n: 1 })).toBe("Hide the folder listed in settings (H)");
  });

  it("gives the numbers apart from the words around them", () => {
    expect(fillParts("{n|# match|# matches} · {size}, {x}", { n: "1", size: "2 GB" })).toEqual([
      { text: "1", value: true },
      { text: " match", value: false },
      { text: " · ", value: false },
      { text: "2 GB", value: true },
      { text: ", {x}", value: false },
    ]);
    // the strip over the picture and the split view's header, which style them
    const shown = (f: Parameters<typeof matchedParts>[0]) => matchedParts(f).map((p) => (p.value ? `[${p.text}]` : p.text)).join("");
    expect(shown({ folders: 0, files: 12, alloc: 0 })).toBe("匹配 [12] 项 · [0 B]");
    setLang("en");
    expect(shown({ files: 1, alloc: 0 })).toBe("[1] match · [0 B]");
    expect(shown({ folders: 1, files: 1234, alloc: 0 })).toBe("[1] folder, [1,234] items · [0 B]");
  });

  it("has no Chinese in any English entry and keeps the placeholders", () => {
    const names = (s: string) => [...new Set([...s.matchAll(/\{(\w+)(?:\|[^{}|]*\|[^{}|]*)?\}/g)].map((m) => m[1]))].sort();
    for (const [zh, en] of Object.entries(englishCatalog())) {
      expect(en, zh).not.toMatch(/[㐀-鿿]/);
      expect(names(en), zh).toEqual(names(zh));
      expect(en.replace(/\{\w+(\|[^{}|]*\|[^{}|]*)?\}/g, ""), zh).not.toMatch(/[{}]/); // no half-written forms
    }
  });
});
