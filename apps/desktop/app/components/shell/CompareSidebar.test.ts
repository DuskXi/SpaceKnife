// @vitest-environment happy-dom
// The moves in the side panel of a comparison (UI-W6-46).

import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CompareSummary, MoveItem } from "@/protocol/generated";

const sent = vi.hoisted(() => ({ views: [] as [string, string, unknown][], summary: null as unknown }));
const lit = vi.hoisted(() => vi.fn(async (_p: unknown): Promise<unknown> => null));
vi.mock("@/state/actions", () => ({
  call: (method: string, params: unknown) => (method === "view.lit" ? lit(params) : Promise.resolve(sent.summary)),
  setViewSettings: vi.fn(),
  viewCall: vi.fn(async (view: string, method: string, params: unknown) => void sent.views.push([view, method, params])),
}));
vi.mock("@/state/commands", () => ({ runCommand: vi.fn() }));

import { get, set, type Tab } from "@/state/store";

import CompareSidebar from "./CompareSidebar.vue";

const side = (created_at: string) => ({ kind: "snapshot", path: "a", created_at, bytes_alloc: 0, node_count: 0 });
const move = (m: Partial<MoveItem> = {}): MoveItem => ({
  from: { node: 4, path: "C:\\down\\film.mkv", label: "film.mkv" },
  to: { node: 9, path: "C:\\films\\film.mkv", label: "film.mkv" },
  kind: "file",
  renamed: false,
  base: 700,
  target: 700,
  files: 1,
  of: 1,
  known: 1,
  changed: 0,
  grown: 0,
  evidence: "file_id",
  on_disk: true,
  ...m,
});
const summary = (s: Partial<CompareSummary> = {}) =>
  ({
    view_id: "v1", compare_id: "cmp-1", scope: "", whole: true, base: side("2025-01-01T00:00:00Z"), target: side("2025-01-02T00:00:00Z"),
    span_s: 86400, grow: 0, shrink: 0, net: 0, moved_in: 700, moved_out: 700, free: null, daily: null, days_to_full: null,
    grow_items: [], shrink_items: [], grow_count: 0, shrink_count: 0, moves: [move()], move_count: 1, moved_files: 1, ...s,
  }) as unknown as CompareSummary;

const tab = { id: "t1", kind: "scan", compare: { base: "a", target: "now", phase: "ready", viewId: "v1", info: null, sources: null, message: "", progress: null } } as unknown as Tab;
async function shown(s: CompareSummary, direction = "all") {
  sent.summary = s;
  set({ views: { v1: { info: { seq: 1 }, frame: null, state: { direction, selected: null } } } as never });
  const w = mount(CompareSidebar, { props: { tab } });
  await flushPromises();
  return w;
}
type W = Awaited<ReturnType<typeof shown>>;
const list = (w: W, name: string) => w.find(`section[aria-label="${name}"]`);

beforeEach(() => void (sent.views = []));

describe("the moves in the side panel", () => {
  it("are a list of their own, and each row leads to both ends", async () => {
    const w = await shown(summary());
    const l = list(w, "移动");
    expect(l.text()).toContain("film.mkv");
    expect(l.text()).toContain("从 C:\\down 搬来");
    expect(l.find("[role=listitem]").attributes("title")).toContain("按文件编号认出");
    await l.find(".cmp-row").trigger("click");
    await l.find("[aria-label=看原来的位置]").trigger("click");
    expect(sent.views).toEqual([
      ["v1", "view.reveal", { key: 9 }],
      ["v1", "view.reveal", { key: 4 }],
    ]);
    // pointed at: lit where it is now, only outlined where it was
    lit.mockResolvedValue({ generation: 1, nodes: [9, 4], inside: [], levels: 3, outside: 0, missing: 0, total: 700, seen: 700 });
    await l.find(".cmp-row").trigger("mouseenter");
    await vi.waitFor(() => expect(get().views.v1!.hint).toBeDefined());
    expect(lit).toHaveBeenCalledWith(expect.objectContaining({ nodes: [9, 4] }));
    expect(get().views.v1!.hint).toMatchObject({ nodes: [9], inside: [{ node: 4, part: null }] });
    await l.find(".cmp-row").trigger("mouseleave");
    expect(w.text()).toContain("只换了位置，不算增长和减少");
  });

  it("follow the changes shown", async () => {
    expect(list(await shown(summary(), "grow"), "移动").exists()).toBe(false);
    const only = await shown(summary(), "moved");
    expect(list(only, "移动").exists()).toBe(true);
    expect(list(only, "增长最多").exists()).toBe(false);
    // nothing moved: no empty list, unless that is what was asked for
    const none = { moves: [], move_count: 0, moved_in: 0, moved_out: 0 };
    expect(list(await shown(summary(none)), "移动").exists()).toBe(false);
    expect(list(await shown(summary(none), "moved"), "移动").text()).toContain("没有移动的项");
  });

  it("say what came into the folder on screen and what left it", async () => {
    const w = await shown(summary({ whole: false, scope: "C:\\films", moved_in: 700, moved_out: 0, net: 700, move_count: 30 }));
    expect(w.text()).toContain("搬进来 700 B");
    expect(w.text()).not.toContain("搬出去");
    expect(list(w, "移动").text()).toContain("另有 29 处较小的移动");
  });
});
