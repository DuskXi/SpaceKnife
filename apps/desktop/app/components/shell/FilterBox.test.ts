// @vitest-environment happy-dom
// The filter box: the colouring mirror, the completion panel under the arrow keys and Tab, and Esc
// closing the panel, then clearing, then leaving the box.

import { mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { FilterParse } from "@/protocol/generated";
import { type AppState, resetState, set } from "@/state/store";

const editFilter = vi.fn(async (_view: string, _text: string, _cursor: number | null, _now?: boolean) => {});
const switchFilterSyntax = vi.fn(async (_view: string, _to: string) => {});
vi.mock("@/state/actions", async (orig) => ({
  ...(await orig<typeof import("@/state/actions")>()),
  editFilter: (v: string, text: string, cursor: number | null, now?: boolean) => editFilter(v, text, cursor, now),
  switchFilterSyntax: (v: string, to: string) => switchFilterSyntax(v, to),
}));

const { default: FilterBox } = await import("./FilterBox.vue");

function view(text: string, parse: Partial<FilterParse> | null, filterSyntax = "skf") {
  const p = parse ? ({ text, tokens: [], diagnostics: [], completion: null, conditions: [], normal: null, pending: null, ...parse } as FilterParse) : null;
  set({ views: { v1: { filterText: text, filterSyntax, parse: p } } as unknown as AppState["views"] });
}

describe("FilterBox", () => {
  beforeEach(() => {
    resetState();
    editFilter.mockClear();
  });

  it("colours the text as parsed", async () => {
    view("*.mp4", { tokens: [{ kind: "mask", start: 0, end: 5 }] });
    const w = mount(FilterBox, { props: { viewId: "v1" } });
    await nextTick();
    expect(w.find(".filter-mirror span.t-mask").text()).toBe("*.mp4");
    expect((w.find("input").element as HTMLInputElement).value).toBe("*.mp4");
    w.unmount();
  });

  it("picks a completion with the arrows and Tab, keeping those keys to itself", async () => {
    view(":cl", { completion: { context: "keyword", start: 0, end: 3, typed: ":cl", candidates: [":class:", ":clear"] } as FilterParse["completion"] });
    const w = mount(FilterBox, { props: { viewId: "v1" }, attachTo: document.body });
    const input = w.find("input");
    await input.trigger("focus");
    expect(w.findAll(".panel-row").map((r) => r.find(".cand").text())).toEqual([":class:", ":clear"]);
    const onWindow = vi.fn();
    window.addEventListener("keydown", onWindow);
    await input.trigger("keydown", { key: "ArrowDown" });
    expect(w.find(".panel-row.on .cand").text()).toBe(":clear");
    await input.trigger("keydown", { key: "Tab" });
    expect((input.element as HTMLInputElement).value).toBe(":clear");
    expect(editFilter).toHaveBeenLastCalledWith("v1", ":clear", 6, true);
    window.removeEventListener("keydown", onWindow);
    expect(onWindow).not.toHaveBeenCalled();
    w.unmount();
  });

  it("closes the panel on Esc, then clears the text", async () => {
    view("x", { diagnostics: [{ code: "incomplete", severity: "error", start: 0, end: 1, cond_start: 0, cond_end: 1, expected: [], text: "x" }] });
    const w = mount(FilterBox, { props: { viewId: "v1" }, attachTo: document.body });
    const input = w.find("input");
    await input.trigger("focus");
    expect(w.find(".panel-error").text()).toContain("条件还没写完");
    await input.trigger("keydown", { key: "Escape" });
    expect(w.find(".filter-panel").exists()).toBe(false);
    expect(editFilter).not.toHaveBeenCalled();
    await input.trigger("keydown", { key: "Escape" });
    expect(editFilter).toHaveBeenLastCalledWith("v1", "", 0, true);
    w.unmount();
  });

  it("offers the two languages from its icon and says which one it reads", async () => {
    view("report", null, "everything");
    const w = mount(FilterBox, { props: { viewId: "v1" }, attachTo: document.body });
    const button = w.find(".syntax-btn");
    expect(button.attributes("aria-label")).toBe("过滤语法：Everything 式");
    expect(w.find(".syntax-mark").exists()).toBe(true);
    expect(w.find("input").attributes("placeholder")).toContain("ext:pdf");
    await button.trigger("click");
    await nextTick();
    const items = w.findAll('[role="menuitemradio"]');
    expect(items.map((i) => i.attributes("aria-checked"))).toEqual(["false", "true"]);
    expect(document.activeElement).toBe(items[1]!.element);
    await w.find('[role="menu"]').trigger("keydown", { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]!.element);
    await items[0]!.trigger("click");
    expect(switchFilterSyntax).toHaveBeenLastCalledWith("v1", "skf");
    expect(w.find('[role="menu"]').exists()).toBe(false);
    expect(document.activeElement).toBe(w.find("input").element);
    w.unmount();
  });

  it("says what a name does beside it, and points at a `;` that means nothing here", async () => {
    view("si", { syntax: "everything", completion: { context: "keyword", start: 0, end: 2, typed: "si", candidates: ["size:", "size-on-disk:"] } as FilterParse["completion"] }, "everything");
    const w = mount(FilterBox, { props: { viewId: "v1" }, attachTo: document.body });
    await w.find("input").trigger("focus");
    expect(w.findAll(".panel-row .detail").map((d) => d.text())).toEqual(["文件长度", "占用大小"]);
    expect(w.find(".panel-cheats").text()).toContain("size:>1gb");
    const hint = { code: "other_syntax", severity: "warning", start: 1, end: 2, cond_start: 0, cond_end: 3, expected: ["|"], text: ";" } as FilterParse["diagnostics"][number];
    view("a;b", { syntax: "everything", diagnostics: [hint] }, "everything");
    await nextTick();
    expect(w.find(".panel-error").exists()).toBe(false);
    expect(w.find(".panel-hint").text()).toContain("或者");
    w.unmount();
  });

  it("shows a mistake elsewhere although the word at the caret is complete", async () => {
    const mistake = { code: "unsupported_function", severity: "error", start: 0, end: 5, cond_start: 0, cond_end: 5, expected: [], text: "dupe:" } as FilterParse["diagnostics"][number];
    const completion = { context: "date", start: 9, end: 14, typed: "today", candidates: ["today"] } as FilterParse["completion"];
    view("dupe: dm:today", { syntax: "everything", completion, diagnostics: [mistake] }, "everything");
    const w = mount(FilterBox, { props: { viewId: "v1" }, attachTo: document.body });
    await w.find("input").trigger("focus");
    expect(w.findAll(".panel-row")).toHaveLength(0);
    expect(w.find(".panel-error").text()).toContain("没有记录这项信息");
    w.unmount();
  });

  it("is disabled without a scan", () => {
    const w = mount(FilterBox, { props: { viewId: null, disabled: true } });
    expect(w.find("input").attributes("disabled")).toBeDefined();
    expect(w.find("input").attributes("placeholder")).toBe("开始扫描后可以过滤");
    w.unmount();
  });
});
