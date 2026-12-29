// @vitest-environment happy-dom
// The 「类别」 page of the details and what a folder has in it: the class totals down to languages
// (UI-MAIN-65), 「按用途」 (UI-MAIN-72), 「里面是什么」 (UI-MAIN-71).

import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import { testTree } from "@/lib/testing/classTree";
import type { FilterVocab, FolderLook, SettingsState, TreePurposesResult, TreeSummaryResult } from "@/protocol/generated";
import { type AppState, get, resetState, set } from "@/state/store";

const cancellable = vi.fn((_m: string, _p: object): { promise: Promise<unknown>; cancel(): void } => ({ promise: Promise.resolve(null), cancel: () => undefined }));
const filterByClass = vi.fn((_v: string, _n: string) => {});
const viewCall = vi.fn(async (_v: string, _m: string, _p: object) => undefined);
const call = vi.fn(async (_m: string, _p: object): Promise<unknown> => ({ generation: 1, marks: [] }));
vi.mock("@/state/actions", async (orig) => ({
  ...(await orig<typeof import("@/state/actions")>()),
  cancellable: (m: string, p: object) => cancellable(m, p),
  filterByClass: (v: string, n: string) => filterByClass(v, n),
  call: (m: string, p: object) => call(m, p),
  viewCall: (v: string, m: string, p: object) => viewCall(v, m, p),
}));
const { default: ClassStats } = await import("./InspectorClassStats.vue");
const { default: Contents } = await import("./InspectorContents.vue");
const { default: Purposes } = await import("./InspectorPurposes.vue");

const tree = testTree();
const stat = (level: 1 | 2 | 3, id: string, bytes: number, files = 1) => ({ index: tree.index(id, level) - tree.node(level, 0), bytes, files });
const summary = {
  node: { id: 7, name: "work", kind: "dir", alloc: 1000, files: 9 },
  path: "D:\\work",
  generation: 1,
  classes: [
    { class_id: "code", files: 6, bytes: 700, parts: [] },
    { class_id: "video", files: 3, bytes: 300, parts: [] },
  ],
  levels: {
    version: 1,
    tops: [stat(1, "code", 700, 6), stat(1, "video", 300, 3)],
    mids: [stat(2, "code/source", 400, 4), stat(2, "code/build", 300, 2), stat(2, "video/film", 300, 3)],
    details: [stat(3, "code/rust", 250, 2), stat(3, "code/python", 150, 2), stat(3, "code/native", 300, 2), stat(3, "video/mp4", 300, 3)],
  },
  place: null,
} as unknown as TreeSummaryResult;

beforeEach(() => {
  resetState();
  set({
    classTree: tree,
    vocab: { classes: [] } as unknown as FilterVocab,
    settings: { values: {} } as unknown as SettingsState,
    views: { v1: { frame: null, state: { color_mode: "class" } } } as unknown as AppState["views"],
  });
  cancellable.mockClear();
  filterByClass.mockClear();
  viewCall.mockClear();
});

describe("the class totals", () => {
  const stats = () => mount(ClassStats, { props: { s: summary, viewId: "v1", className: (id: string) => id } });
  const names = (w: ReturnType<typeof stats>) => w.findAll(".cstat-item").map((r) => `${r.classes().find((c) => /^d\d$/.test(c))} ${r.find(".cstat-name").text()}`);

  it("open a class to its groups, at 「细」 a group to its kinds", async () => {
    const w = stats();
    expect(names(w)).toEqual(["d0 code", "d1 Source", "d1 Build", "d0 video"]);
    set({ settings: { values: { "appearance.class_level": "fine" } } as unknown as SettingsState });
    await nextTick();
    expect(names(w)).toEqual(["d0 code", "d1 Source", "d2 Rust", "d2 Python", "d1 Build", "d0 video"]);
    await w.find(".cstat-turn").trigger("click");
    expect(names(w)).toEqual(["d0 code", "d0 video"]);
    set({ settings: { values: { "appearance.class_level": "coarse" } } as unknown as SettingsState });
    await nextTick();
    expect(names(w)).toEqual(["d0 code", "d0 video"]);
    expect(w.find(".cstat-turn").exists()).toBe(false);
  });

  it("filter by the class, the group or the kind that is clicked", async () => {
    const w = stats();
    await w.findAll(".cstat-row")[1]!.trigger("click"); // a backend whose filters don't know it
    expect(filterByClass).not.toHaveBeenCalled();
    set({ vocab: { classes: [], kinds: [{ id: "code/source" }] } as unknown as FilterVocab });
    await nextTick();
    await w.findAll(".cstat-row")[1]!.trigger("click");
    expect(filterByClass).toHaveBeenLastCalledWith("v1", "code/source");
    await w.findAll(".cstat-row")[0]!.trigger("click");
    expect(filterByClass).toHaveBeenLastCalledWith("v1", "code");
  });

  it("are the ten classes where the backend has no levels", () => {
    const w = mount(ClassStats, { props: { s: { ...summary, levels: null }, viewId: "v1", className: (id: string) => id } });
    expect(names(w)).toEqual(["d0 code", "d0 video"]);
    expect(w.find(".class-slider").exists()).toBe(false);
  });

  it("light their class, group or kind in the picture, only in this folder", async () => {
    vi.useFakeTimers();
    set({ vocab: { classes: [], kinds: [{ id: "code/source" }] } as unknown as FilterVocab });
    call.mockClear();
    call.mockImplementation(async () => ({ generation: 1, nodes: [3], inside: [], levels: 4, outside: 0, missing: 0, total: 1, seen: 1 }));
    const w = stats();
    const rows = w.findAll(".cstat-row");
    await rows[0]!.trigger("mouseenter");
    await vi.advanceTimersByTimeAsync(100);
    expect(call).toHaveBeenLastCalledWith("view.lit", expect.objectContaining({ class_id: "code", nodes: [7], generation: 1, filter: null }));
    expect(get().views.v1!.hint).toMatchObject({ nodes: [3], color: expect.stringMatching(/^#[0-9a-f]{6}$/i) });
    await rows[0]!.trigger("mouseleave", { relatedTarget: rows[1]!.element });
    await rows[1]!.trigger("mouseenter");
    await vi.advanceTimersByTimeAsync(0);
    expect(call).toHaveBeenLastCalledWith("view.lit", expect.objectContaining({ class_id: null, nodes: [7], filter: ":class:code/source" }));
    await rows[1]!.trigger("mouseleave");
    expect(get().views.v1!.hint).toBeUndefined();
    w.unmount();
    vi.useRealTimers();
  });
});

const look: FolderLook = {
  kind: "training",
  name: "模型训练",
  sure: "high",
  also: null,
  count: 4,
  line: "",
  why: [{ why: "x", material: null, value: 6, text: "有 6 份按步数编号的检查点" }],
  parts: [
    { material: "training_checkpoints", name: "训练检查点", files: 6, bytes: 820, share: 0.82, detail: null },
    { material: "data_files", name: "数据文件", files: 2, bytes: 110, share: 0.11, detail: null },
  ],
  files: 9,
  bytes: 1000,
  class_version: 1,
} as unknown as FolderLook;

describe("what is in a folder", () => {
  it("says what it looks like, how sure that is, and why only when asked", async () => {
    const w = mount(Contents, { props: { look, known: false, viewId: "v1" } });
    expect(w.find(".contents-head").text()).toBe("看起来是模型训练，有 4 个把握高");
    expect(w.findAll(".contents-parts li").map((x) => x.text().replace(/\s+/g, " "))).toEqual(["训练检查点820 B82%", "数据文件110 B11%", "其余的70 B7%"]);
    expect(w.text()).not.toContain("按步数编号");
    await w.find(".contents-why").trigger("click");
    expect(w.text()).toContain("有 6 份按步数编号的检查点");
    expect(w.text()).toContain("不代表能不能删");
  });

  it("doesn't guess where it can't tell, nor where a rule has said it", () => {
    const mix = mount(Contents, { props: { look: { ...look, sure: null, name: "几类混在一起", why: [] }, known: false, viewId: "v1" } });
    expect(mix.find(".contents-head").text()).toBe("几类混在一起");
    const known = mount(Contents, { props: { look, known: true, viewId: "v1" } });
    expect(known.find(".contents-head").exists()).toBe(false);
    expect(known.findAll(".contents-parts li")).toHaveLength(3);
  });
});

describe("by purpose", () => {
  const group = (purpose: string, name: string, bytes: number, places: object[] = []) => ({ purpose, name, files: 1, bytes, share: bytes / 1000, places, more: places.length ? 5 : 0, more_bytes: 10 });
  const at = (node: number, path: string, by: string, name: string | null, partly = false) => ({ node, path, by, kind: null, name, sure: null, partly, files: 1, bytes: 100 });
  const result = {
    groups: [
      group("models_and_training", "模型和训练", 500, [at(11, "D:\\work\\llm-tests", "contents", "模型训练"), at(12, "C:\\Users\\lenny\\.ollama\\models", "rule", "多数文件认不出类型"), at(13, "D:\\Downloads", "files", null, true)]),
      ...Array.from({ length: 11 }, (_, i) => group(["games", "video", "audio", "code", "chat", "system", "software", "backups", "documents", "databases", "other"][i]!, `G${i}`, 100 - i)),
    ],
    files: 9,
    bytes: 1000,
    generation: 1,
  } as unknown as TreePurposesResult;

  it("lists the space by what it is for, with the places and why they are there", async () => {
    // the rule's own words come with the path
    call.mockResolvedValue({ generation: 1, marks: [{ node: 12, path: "", parts: ["C:\\", "Users", "lenny", ".ollama", "models"], spans: [{ from: 3, to: 4, within: null, place: { id: "ollama", name: "Ollama 的模型", kind: "ai", sure: "known", note: "", why: [], first: 1, last: 12, pack: null } }] }] });
    set({ conn: "ready" });
    cancellable.mockReturnValue({ promise: Promise.resolve(result), cancel: () => undefined });
    const w = mount(Purposes, { props: { s: summary, viewId: "v1", scanId: "s1" } });
    await flushPromises();
    expect(cancellable).toHaveBeenCalledWith("tree.purposes", expect.objectContaining({ scan_id: "s1", node: 7 }));
    expect(w.findAll(".purpose-why").map((x) => x.text())).toEqual(["看起来是模型训练", "Ollama 的模型 · 按规则", "散放的文件 · 只是里面的一部分"]);
    expect(w.find(".purpose-more").text()).toBe("另有 5 处，共 10 B");
    await w.find(".purpose-places button").trigger("click");
    expect(viewCall).toHaveBeenCalledWith("v1", "view.reveal", { key: 11 });
    // the smaller ones together, until asked for
    expect(w.findAll(".purposes-list > li")).toHaveLength(9);
    await w.find(".purpose-row.rest").trigger("click");
    expect(w.findAll(".purposes-list > li")).toHaveLength(12);
  });
});
