import { beforeEach, describe, expect, it, vi } from "vitest";

import { testTree } from "@/lib/testing/classTree";
import type { FilterVocab, SettingsState } from "@/protocol/generated";
import { type AppState, get, resetState, set } from "@/state/store";
import { encodeFrame, TREEMAP_ROWS } from "@/visual/testing/fixtures";

/** Saves arrive after a while: every one brings the settings as they were then. */
const saves: (() => void)[] = [];
const updateSettings = vi.fn((p: Record<string, string>) => new Promise<void>((done) => saves.push(() => (set({ settings: { values: { ...get().settings!.values, ...p } } as unknown as SettingsState }), done()))));
const saveAll = async () => {
  while (saves.length) {
    saves.shift()!();
    await new Promise((r) => setTimeout(r, 0));
  }
};
const setViewSettings = vi.fn((_v: string, _p: object) => Promise.resolve());
vi.mock("@/state/actions", async (orig) => ({ ...(await orig<typeof import("@/state/actions")>()), updateSettings: (p: Record<string, string>) => updateSettings(p), setViewSettings: (v: string, p: object) => setViewSettings(v, p) }));
const { classLevel, cycleClassLevel, forgetColors, lookOnlyAt, shadesFor, stepClassLevel } = await import("./classLevel");

const tree = testTree(7);
const frame = () => {
  const f = encodeFrame("drawlist.v1", TREEMAP_ROWS, { class_tree: 7 }).frame;
  const of = (v: number) => new Uint8Array(f.count).fill(v);
  return { ...f, kinds: { top: of(0), mid: of(0), detail: of(0), topShare: of(100), midShare: of(100), detailShare: of(100) } } as typeof f;
};

beforeEach(async () => {
  await saveAll();
  resetState();
  forgetColors();
  updateSettings.mockClear();
  setViewSettings.mockClear();
  set({ classTree: tree, vocab: { classes: [] } as unknown as FilterVocab, settings: { values: {} } as unknown as SettingsState, views: { v1: { state: { color_mode: "class", scan_id: "s1" } } } as unknown as AppState["views"] });
});

describe("the class level", () => {
  it("is saved, shows at once, stops at its ends and goes round with Shift+C", () => {
    expect(classLevel()).toBe("medium");
    stepClassLevel(1);
    expect(classLevel()).toBe("fine");
    expect(updateSettings).toHaveBeenLastCalledWith({ "appearance.class_level": "fine" });
    stepClassLevel(1);
    expect(updateSettings).toHaveBeenCalledTimes(1);
    cycleClassLevel("v1", { color_mode: "class" });
    expect(classLevel()).toBe("coarse");
    expect(setViewSettings).not.toHaveBeenCalled();
  });

  it("doesn't go back to a step on the way when the settings come back late", async () => {
    stepClassLevel(1);
    stepClassLevel(1, true);
    stepClassLevel(1, true); // medium → fine → coarse → medium
    stepClassLevel(1);
    expect(classLevel()).toBe("fine");
    saves.shift()!(); // the first save arrives
    await new Promise((r) => setTimeout(r, 0));
    expect(classLevel()).toBe("fine");
    stepClassLevel(1, true);
    await saveAll();
    expect(classLevel()).toBe("coarse");
    expect(get().settings!.values["appearance.class_level"]).toBe("coarse");
    expect(get().levelAsked).toBe(null);
  });

  it("puts the colours by class on first", () => {
    cycleClassLevel("v1", { color_mode: "time" });
    expect(setViewSettings).toHaveBeenCalledWith("v1", { color_mode: "class" });
    expect(classLevel()).toBe("medium");
  });
});

describe("shadesFor", () => {
  it("is worked out once per frame and level", () => {
    const f = frame();
    const a = shadesFor("v1", f)!;
    expect(a.level).toBe(2);
    expect(shadesFor("v1", f)).toBe(a);
    stepClassLevel(1);
    expect(shadesFor("v1", f)!.level).toBe(3);
  });

  it("leaves the picture as it is at 「粗」, in another colour mode and for another tree's numbers", () => {
    const f = frame();
    stepClassLevel(-1);
    expect(shadesFor("v1", f)).toBe(null);
    lookOnlyAt("v1", "video"); // one class alone has its colours at 「粗」 too
    expect(shadesFor("v1", f)!.only).toBe(0);
    lookOnlyAt("v1", "video");
    expect(get().views.v1!.onlyClass).toBe(null);
    stepClassLevel(1);
    set({ classTree: testTree(8) });
    expect(shadesFor("v1", f)).toBe(null);
    set({ classTree: tree, views: { v1: { state: { color_mode: "flat", scan_id: "s1" } } } as unknown as AppState["views"] });
    expect(shadesFor("v1", f)).toBe(null);
  });
});
