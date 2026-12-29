// @vitest-environment happy-dom
// The toolbar's colour modes: a hovered or focused mode shows its legend (after a pause the first
// time, at once when moving on to the next mode), a right-click opens where its colours are set,
// a click picks it. Beside 「类别」 the class level's slider; its legend can be used and changes it too.

import { mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { FilterVocab, SettingsState, ViewState } from "@/protocol/generated";
import { testTree } from "@/lib/testing/classTree";
import { type AppState, get, resetState, set } from "@/state/store";

const openSettingsTab = vi.fn((_page?: string) => {});
const setViewSettings = vi.fn((_view: string, _patch: object) => {});
vi.mock("@/state/actions", async (orig) => ({
  ...(await orig<typeof import("@/state/actions")>()),
  openSettingsTab: (page?: string) => openSettingsTab(page),
  setViewSettings: (view: string, patch: object) => setViewSettings(view, patch),
  updateSettings: async (values: object) => set((s) => ({ settings: { ...s.settings!, values: { ...s.settings!.values, ...values } } })),
}));

const { default: ColorModes } = await import("./ColorModes.vue");

const vocab = { classes: [{ id: "image", name: "图片", color: "", color_light: "" }] } as unknown as FilterVocab;

let w: VueWrapper | null = null;
const mode = (i: number) => w!.findAll("button")[i]!; // 类别 扁平 时间 分支
const tip = () => w!.find(".legend-tip");

describe("ColorModes", () => {
  beforeEach(() => {
    resetState();
    set({ vocab, views: { v1: { frame: null } } as unknown as AppState["views"] });
    openSettingsTab.mockClear();
    setViewSettings.mockClear();
    vi.useFakeTimers();
    w = mount(ColorModes, { props: { viewId: "v1", st: { color_mode: "class" } as ViewState }, attachTo: document.body });
  });

  afterEach(() => {
    w?.unmount();
    vi.useRealTimers();
  });

  it("shows the hovered mode's legend after a pause, follows the pointer to the next mode, and goes", async () => {
    await mode(2).trigger("mouseenter");
    vi.advanceTimersByTime(300);
    await nextTick();
    expect(tip().exists()).toBe(false);
    vi.advanceTimersByTime(60);
    await nextTick();
    expect(tip().find(".lt-title").text()).toBe("时间配色");
    expect(tip().findAll(".lt-row").map((r) => r.text())).toContain("1 周 – 1 个月");
    expect(mode(2).attributes("aria-describedby")).toBe("sk-color-legend");
    // on to the next mode: the legend changes at once
    await mode(2).trigger("mouseleave");
    await mode(0).trigger("mouseenter");
    await nextTick();
    expect(tip().find(".lt-title").text()).toBe("类别配色");
    await tip().find(".lt-link").trigger("click"); // the one of the classes can be used
    expect(openSettingsTab).toHaveBeenLastCalledWith("classes");
    // away: gone after a moment
    await mode(0).trigger("mouseleave");
    vi.advanceTimersByTime(200);
    await nextTick();
    expect(tip().exists()).toBe(false);
  });

  it("keeps a legend with rows to point at while the pointer is in it, and goes into it with ↓", async () => {
    await mode(2).trigger("mouseenter");
    vi.advanceTimersByTime(400);
    await nextTick();
    await mode(2).trigger("mouseleave");
    await tip().trigger("mouseenter");
    vi.advanceTimersByTime(1000);
    await nextTick();
    expect([tip().find(".lt-title").text(), tip().attributes("role")]).toEqual(["时间配色", "dialog"]);
    await tip().trigger("mouseleave");
    vi.advanceTimersByTime(200);
    await nextTick();
    expect(tip().exists()).toBe(false);
    // 「扁平」 has nothing to point at
    await mode(1).trigger("focus");
    expect(tip().attributes("role")).toBe("tooltip");
    await mode(1).trigger("keydown", { key: "ArrowDown" });
    expect(tip().element.contains(document.activeElement)).toBe(false);
    await mode(2).trigger("focus");
    await mode(2).trigger("keydown", { key: "ArrowDown" });
    await nextTick();
    expect(document.activeElement!.textContent).toBe("1 天内");
    await tip().trigger("keydown", { key: "Escape" });
    expect([tip().exists(), document.activeElement === mode(2).element]).toEqual([false, true]);
  });

  it("puts the legend from the mode to the right, within the window: less of the picture under it", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { left: { time: 700, branch: 760 }[this.dataset.mode ?? ""] ?? 500 } as DOMRect;
    });
    const at = async (i: number) => {
      await mode(i).trigger("focus");
      await nextTick();
      return tip().attributes("style");
    };
    vi.stubGlobal("innerWidth", 1200);
    expect(await at(2)).toBe("left: 200px; right: auto;");
    vi.stubGlobal("innerWidth", 1000); // no room beyond the edge
    expect(await at(3)).toBe("left: 192px; right: auto;");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows the legend at once for the keyboard, and Esc closes it", async () => {
    await mode(3).trigger("focus");
    expect(tip().find(".lt-title").text()).toBe("分支配色");
    await mode(3).trigger("keydown", { key: "Escape" });
    expect(tip().exists()).toBe(false);
  });

  it("opens where a mode's colours are set on a right-click", async () => {
    await mode(1).trigger("focus");
    await mode(0).trigger("contextmenu");
    expect(openSettingsTab).toHaveBeenLastCalledWith("classes");
    expect(tip().exists()).toBe(false);
    await mode(2).trigger("contextmenu");
    expect(openSettingsTab).toHaveBeenLastCalledWith("appearance");
  });

  describe("with the class tree", () => {
    const level = () => get().settings!.values["appearance.class_level"] ?? "medium";
    const slider = () => w!.find(".class-cells");
    beforeEach(async () => {
      set({ classTree: testTree(), settings: { values: {} } as unknown as SettingsState });
      await nextTick();
    });

    it("has one slider in three steps, for the keyboard too", async () => {
      expect(slider().attributes()).toMatchObject({ role: "slider", "aria-valuenow": "2", "aria-valuemax": "3" });
      await slider().trigger("keydown", { key: "ArrowRight" });
      expect(level()).toBe("fine");
      await slider().trigger("keydown", { key: "ArrowRight" }); // at its end
      expect(level()).toBe("fine");
      await slider().trigger("keydown", { key: "Home" });
      expect(level()).toBe("coarse");
      expect(slider().attributes("aria-valuetext")).toContain("粗");
    });

    it("is gone with another colour mode", async () => {
      await w!.setProps({ st: { color_mode: "time" } as ViewState });
      expect(slider().exists()).toBe(false);
    });

    it("goes into the legend with ↓, looks at one class alone and back, and out with Esc", async () => {
      await mode(0).trigger("focus");
      await mode(0).trigger("keydown", { key: "ArrowDown" });
      await nextTick();
      expect(tip().element.contains(document.activeElement)).toBe(true);
      const image = tip().find('[data-class="image"]');
      await image.trigger("click");
      expect(get().views.v1!.onlyClass).toBe("image");
      expect(tip().find(".lt-only").text()).toContain("只看「图片」");
      await image.trigger("click");
      expect(get().views.v1!.onlyClass).toBe(null);
      // used from the keyboard it stays without the pointer, with the mouse it goes with it
      await tip().trigger("mouseleave");
      vi.advanceTimersByTime(200);
      await nextTick();
      expect(tip().exists()).toBe(true);
      await tip().trigger("pointerdown");
      await tip().trigger("mouseleave");
      vi.advanceTimersByTime(200);
      await nextTick();
      expect(tip().exists()).toBe(false);
      await mode(0).trigger("keydown", { key: "ArrowDown" });
      await nextTick();
      await tip().trigger("keydown", { key: "Escape" });
      expect(tip().exists()).toBe(false);
      expect(document.activeElement).toBe(mode(0).element);
    });
  });

  it("picks a mode on a click", async () => {
    await mode(2).trigger("click");
    expect(setViewSettings).toHaveBeenCalledWith("v1", { color_mode: "time" });
  });
});
