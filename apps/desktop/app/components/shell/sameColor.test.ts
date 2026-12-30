// @vitest-environment happy-dom
// The same thing has the same colour wherever it is shown, at every class level (UI-VZ-35): in the
// picture, its legend, the class totals, 「里面是什么」, 「按用途」, the largest files and the hover card.

import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { ThemeName } from "@design/tokens";

import { apart, tintOf } from "@/lib/classShades";
import { classColors } from "@/lib/classes";
import type { LevelNo } from "@/lib/classTree";
import { testTree } from "@/lib/testing/classTree";
import { applyClassScheme, applyTheme, CLASS_SCHEMES, palette } from "@/lib/theme";
import type { FilterVocab, FolderLook, SettingsState, TopFile, TreePurposesResult, TreeSummaryResult } from "@/protocol/generated";
import { type AppState, get, resetState, set } from "@/state/store";
import { fillOf } from "@/treemap/paint";
import { Kind } from "@/visual/frame";
import { encodeFrame } from "@/visual/testing/fixtures";
import type { HoverInfo, VisualFrame } from "@/visual/types";

const tree = testTree();
const no = (id: string, level: LevelNo) => tree.index(id, level) - tree.node(level, 0);

/** The files on this drive. A project has taken over the training run: its weights and checkpoints
 * are 「项目里的其他文件」 in the class tree, whatever they are by themselves. */
const FILES = [
  { node: 11, name: "docker_data.vhdx", bytes: 900, kind: "archive/disk", mid: "archive/vm" },
  { node: 12, name: "model-00001.safetensors", bytes: 800, kind: "code/data", mid: "code/in-project" },
  { node: 13, name: "main.rs", bytes: 300, kind: "code/rust", mid: "code/source" },
  { node: 14, name: "clip.mp4", bytes: 500, kind: "video/mp4", mid: "video/film" },
  { node: 15, name: "tool.py", bytes: 200, kind: "code/python", mid: "code/source" },
  // too small for a block of its own: not in the picture, only among the largest files
  { node: 16, name: "ext4.vhdx", bytes: 100, kind: "archive/disk", mid: "archive/vm" },
] as const;
const FOLDED = { node: 20, name: "checkpoint-1000", bytes: 700, kind: "code/data", mid: "code/in-project" } as const;
const top = (id: string) => id.split("/")[0]!;
const classAt = (x: { kind: string; mid: string }) => ({ version: 1, top: { index: no(top(x.kind), 1), percent: 100 }, mid: { index: no(x.mid, 2), percent: 100 }, detail: { index: no(x.kind, 3), percent: 100 } });

const tops = tree.nodes.filter((n) => n.level === 1);
const vocab = { classes: tops.map((c) => ({ id: c.id, name: c.name, color: "", color_light: "", extensions: [] })), kinds: [] } as unknown as FilterVocab;

function frameOf(): VisualFrame {
  const rows = [...FILES.slice(0, 5), FOLDED];
  const f = encodeFrame(
    "drawlist.v1",
    rows.map((r) => ({ key: r.node, node: r.node, parent: -1, kind: r === FOLDED ? Kind.COLLAPSED : Kind.FILE, depth: 1, geo: [0, 0, 60, 60], size: BigInt(r.bytes), name: r.name, cls: no(top(r.kind), 1) })),
    { class_tree: 1 },
  ).frame;
  const u8 = (g: (r: (typeof rows)[number]) => number) => Uint8Array.from(rows, g);
  return { ...f, kinds: { top: u8((r) => no(top(r.kind), 1)), mid: u8((r) => no(r.mid, 2)), detail: u8((r) => no(r.kind, 3)), topShare: u8(() => 100), midShare: u8(() => 100), detailShare: u8(() => 100) } };
}

const node = (x: { node: number; name: string; bytes: number }, kind: "file" | "dir" = "file") => ({ id: x.node, name: x.name, kind, ext: "", parent: 1, alloc: x.bytes, size: x.bytes, files: 4, dirs: 0, ctime: 1, mtime: 1, atime: 1 });
const sumBy = (key: (f: (typeof FILES)[number]) => string) => {
  const out = new Map<string, number>();
  for (const f of FILES) out.set(key(f), (out.get(key(f)) ?? 0) + f.bytes);
  return [...out].sort((a, b) => b[1] - a[1]);
};
const stat = (level: LevelNo) => ([id, bytes]: [string, number]) => ({ index: no(id, level), bytes, files: 1 });
const levels = { version: 1, tops: sumBy((f) => top(f.kind)).map(stat(1)), mids: sumBy((f) => f.mid).map(stat(2)), details: sumBy((f) => f.kind).map(stat(3)) };
const part = (material: string, bytes: number, kind: string) => ({ material, name: material, files: 1, bytes, share: bytes / 2800, detail: no(kind, 3) });
const look = { kind: "mixed", name: "Mix", sure: null, also: null, count: 1, line: "", why: [], files: 6, bytes: 2800, class_version: 1, parts: [part("virtual_disks", 1000, "archive/disk"), part("model_weights", 800, "code/data"), part("video", 500, "video/mp4"), part("source_code", 500, "code/rust")] } as unknown as FolderLook;
const summary = { node: { ...node({ node: 1, name: "D:\\", bytes: 2800 }, "dir") }, path: "D:\\", generation: 1, classes: sumBy((f) => top(f.kind)).map(([class_id, bytes]) => ({ class_id, bytes, files: 1, parts: [] })), levels, place: null, top_files: FILES.map((f) => ({ node: node(f), rel_parent: "", tag: null, class_id: top(f.kind) })) } as unknown as TreeSummaryResult;
const purposes = { class_version: 1, groups: ([["virtual_machines", 1000, "archive/disk"], ["models_and_training", 800, "code/data"], ["video", 500, "video/mp4"], ["code", 500, "code/rust"]] as const).map(([purpose, bytes, kind]) => ({ detail: no(kind, 3), purpose, name: purpose, files: 1, bytes, share: 0.2, places: [], more: 0, more_bytes: 0 })), files: 6, bytes: 2800, generation: 1 } as unknown as TreePurposesResult;

const call = vi.fn(async (method: string, p: { node: number }): Promise<unknown> => {
  if (method !== "tree.node") return { generation: 1, marks: [] };
  const of = [...FILES, FOLDED].find((f) => f.node === p.node) ?? { ...FOLDED, node: p.node };
  return { node: { ...node(of, of.node === FOLDED.node ? "dir" : "file"), parent: 0 }, path: of.name, class_at: classAt(of), marks: null, place: null };
});
vi.mock("@/state/actions", async (orig) => ({
  ...(await orig<typeof import("@/state/actions")>()),
  call: (m: string, p: { node: number }) => call(m, p),
  cancellable: (m: string) => ({ promise: Promise.resolve(m === "tree.summary" ? summary : m === "tree.purposes" ? purposes : { look: { ...look, parts: [{ ...part("model_weights", 700, "code/data"), share: 1 }], bytes: 700 }, known: false }), cancel: () => undefined }),
}));
const { default: ClassLegend } = await import("@/components/classes/ClassLegend.vue");
const { default: ClassStats } = await import("./InspectorClassStats.vue");
const { default: Contents } = await import("./InspectorContents.vue");
const { default: HoverCard } = await import("./HoverCard.vue");
const { default: Purposes } = await import("./InspectorPurposes.vue");
const { default: TopRow } = await import("./InspectorTopRow.vue");
const { useFileKinds } = await import("@/composables/useFileKinds");
const { forgetColors, shadesFor } = await import("@/state/classLevel");

const hexOf = (c: ArrayLike<number>) => `#${[0, 1, 2].map((i) => Math.round(c[i]! * 255).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
/** A swatch's colour: a filled one's ground, an empty one's edge. */
function swatch(w: VueWrapper, selector: string): string {
  const el = w.find(selector);
  expect(el.exists(), selector).toBe(true);
  const css = el.attributes("style") ?? "";
  const m = /(?:background|color): *(#[0-9a-f]{6}|rgb\([^)]*\))/i.exec(css);
  expect(m, `${selector}: ${css}`).not.toBe(null);
  const v = m![1]!;
  return v.startsWith("#") ? v.toUpperCase() : hexOf(v.match(/\d+/g)!.map((x) => Number(x) / 255));
}

/** The row of the totals that stands for a kind at a level: a class of one group has no row below it. */
const totalsRow = (w: VueWrapper, x: { kind: string; mid: string }, level: number) => {
  const all = [[top(x.kind), 1], [x.mid, 2], [x.kind, 3]] as const;
  const [id, at] = all.slice(0, level).findLast(([id, l]) => w.find(`[data-class="${id}"][data-level="${l}"]`).exists())!;
  return `[data-class="${id}"][data-level="${at}"] .swatch`;
};

let mounted: VueWrapper[] = [];
const show = (...a: Parameters<typeof mount>): VueWrapper => {
  const w = mount(...a) as VueWrapper;
  mounted.push(w);
  return w;
};
let f: VisualFrame;
const row = (n: number) => f.rowOf(n);
/** What the picture fills a block with. */
const drawn = (n: number) => {
  f.shades = shadesFor("v1", f);
  return hexOf(fillOf(f, row(n), "class", tops.map((c) => c.id), undefined, classColors(vocab)));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  resetState();
  forgetColors();
  f = frameOf();
  set({ classTree: tree, vocab, conn: "ready", settings: { values: {} } as unknown as SettingsState, views: { v1: { frame: f, info: f.info, state: { color_mode: "class", scan_id: "s1", zoom_node: 1 } } } as unknown as AppState["views"] });
});
afterEach(() => {
  mounted.forEach((w) => w.unmount());
  mounted = [];
  vi.useRealTimers();
  applyTheme("dark");
  applyClassScheme("several");
});

/** What is the same thing: the file in the picture, its class per level, its material, its purpose. */
const THINGS = [
  { what: "a virtual disk", file: FILES[0], material: "virtual_disks", purpose: "virtual_machines" },
  { what: "weights that a project has taken over", file: FILES[1], material: "model_weights", purpose: "models_and_training" },
  { what: "a video", file: FILES[3], material: "video", purpose: "video" },
  { what: "the most of the source code", file: FILES[2], material: "source_code", purpose: "code" },
] as const;

describe.each(["dark", "light"] as ThemeName[])("in the %s theme", (theme) => {
  it.each(CLASS_SCHEMES.flatMap((s) => ["coarse", "medium", "fine"].map((l) => [s, l] as const)))("%s at %s: every place shows a thing in one colour", async (scheme, level) => {
    applyTheme(theme);
    applyClassScheme(scheme);
    set({ settings: { values: { "appearance.class_level": level } } as unknown as SettingsState });
    const at = { coarse: 1, medium: 2, fine: 3 }[level] as LevelNo;
    f.shades = shadesFor("v1", f);

    const legend = show(ClassLegend, { props: { viewId: "v1" } });
    const stats = show(ClassStats, { props: { s: summary, viewId: "v1", className: (id: string) => id } });
    // every class and group open
    for (let i = 0; i < 12; i++) {
      const closed = stats.find('.cstat-turn[aria-expanded="false"]');
      if (closed.exists()) await closed.trigger("click");
    }
    const contents = show(Contents, { props: { look, known: false, viewId: "v1" } });
    const uses = show(Purposes, { props: { s: summary, viewId: "v1", scanId: "s1" } });
    const files = show({
      components: { TopRow },
      setup: () => ({ list: summary.top_files as TopFile[], kinds: useFileKinds(() => "v1", () => ({ scanId: "s1", generation: 1, nodes: summary.top_files.map((x) => x.node.id) })) }),
      template: `<div><TopRow v-for="(t, i) in list" :key="i" :data-node="t.node.id" :node="t.node" rel="" :tag="null" :cls="t.class_id" :kind="kinds[i]" :whole="1" view-id="v1" /></div>`,
    });
    await flushPromises();

    for (const { what, file, material, purpose } of THINGS) {
      const id = [top(file.kind), file.mid, file.kind][at - 1]!;
      const picture = drawn(file.node);
      expect(
        {
          legend: swatch(legend, at === 1 ? `.lt-row[data-class="${id}"] .swatch` : `.lt-kid[data-class="${id}"][data-level="${at}"] .swatch`),
          totals: swatch(stats, totalsRow(stats, file, at)),
          contents: swatch(contents, `[data-material="${material}"] .swatch`),
          purpose: swatch(uses, `[data-purpose="${purpose}"] .swatch`),
          file: swatch(files, `[data-node="${file.node}"] .swatch`),
          bar: swatch(files, `[data-node="${file.node}"] .top-bar span`),
        },
        `${what}, ${level}`,
      ).toEqual({ legend: picture, totals: picture, contents: picture, purpose: picture, file: picture, bar: picture });
    }
    // one that has no block of its own is like its kind that has one
    expect(swatch(files, `[data-node="16"] .swatch`)).toBe(drawn(11));

    // the hover card, of a file and of a folder
    const hover = (n: number): HoverInfo => ({ viewId: "v1", frame: f, target: row(n), avoid: { x: 0, y: 0, w: 1, h: 1 }, pointer: { x: 0, y: 0 }, placement: "beside" });
    const card = show(HoverCard, { props: { hover: hover(11), bounds: { w: 900, h: 700 } } });
    const settle = async () => {
      await flushPromises();
      vi.advanceTimersByTime(400);
      await flushPromises();
      vi.advanceTimersByTime(400);
      await flushPromises();
      await nextTick();
    };
    await settle();
    expect(swatch(card, ".hc-class .swatch"), `hovered file, ${level}`).toBe(drawn(11));
    await card.setProps({ hover: hover(FOLDED.node) });
    await settle();
    expect(swatch(card, ".hc-look .cstat-stack span"), `hovered folder, ${level}`).toBe(drawn(12));
  });

  it("a folded folder is recognisably in the colour of what is in it", () => {
    applyTheme(theme);
    f.shades = shadesFor("v1", f);
    const ground = palette().treemap.collapsed;
    const [own, faded] = [drawn(12), drawn(FOLDED.node)];
    expect(faded).toBe(tintOf(ground, own).toUpperCase());
    // of all colours in the picture it is nearest to its own
    const others = [11, 13, 14].map(drawn).filter((x) => x !== own);
    for (const o of others) expect(apart(faded, tintOf(ground, own)), o).toBeLessThan(apart(faded, tintOf(ground, o)));
    expect(apart(faded, ground)).toBeGreaterThan(0.04);
  });
});

it("the legend counts what can be counted: its filled swatches, and the bytes of the files as the totals do", async () => {
  set({ settings: { values: { "appearance.class_level": "fine" } } as unknown as SettingsState });
  const legend = show(ClassLegend, { props: { viewId: "v1" } });
  const sizes = () => Object.fromEntries(legend.findAll(".lt-group").map((g) => [g.attributes("data-class"), g.find(".lt-top .mono").text()]));
  // nothing until they are known, rather than another number
  expect(new Set(Object.values(sizes()))).toEqual(new Set([""]));
  await flushPromises();
  // the picture has less of the archives (one is too small for a block) and more of the code (a folder)
  expect(sizes()).toEqual({ code: "1.3 KB", archive: "1000 B", video: "500 B" });
  expect(legend.find(".lt-count").text()).toBe(`这幅图用了 ${legend.findAll(".lt-kid .swatch:not(.hollow)").length} 种颜色`);
});

it("looking at one class alone greys the rest beside the picture too", async () => {
  set({ views: { v1: { ...get().views.v1!, onlyClass: "code" } } });
  f.shades = shadesFor("v1", f);
  const contents = show(Contents, { props: { look, known: false, viewId: "v1" } });
  await nextTick();
  expect(swatch(contents, '[data-material="virtual_disks"] .swatch')).toBe(drawn(11));
  expect(swatch(contents, '[data-material="source_code"] .swatch')).toBe(drawn(13));
});
