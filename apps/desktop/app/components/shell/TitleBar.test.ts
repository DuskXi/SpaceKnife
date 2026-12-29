// @vitest-environment happy-dom
// The title bar renders the store's tabs.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import type { SkApi } from "@/shared/api";
import { setLang } from "@/lib/i18n";
import { get, resetState, set } from "@/state/store";

import TitleBar from "./TitleBar.vue";

function fakeSk(platform: SkApi["platform"] = "win32") {
  return { sk: { platform, host: "app" } as unknown as SkApi };
}

describe("TitleBar", () => {
  beforeEach(() => resetState());
  afterEach(() => {
    setLang("zh-CN");
    vi.unstubAllGlobals();
  });

  it("shows a tab per open tab", async () => {
    window.sk = fakeSk().sk;
    const first = get().tabs[0]!;
    set({ tabs: [first, { ...first, id: "tab-x", title: "D:\\" }] });
    const bar = mount(TitleBar);
    expect(bar.findAll("[role=tab]").map((t) => t.text())).toEqual([first.title, "D:\\"]);
    expect(bar.find("[role=tab][aria-selected=true]").text()).toBe(first.title);
    // the language is reactive: the labels follow without a remount
    setLang("en");
    await nextTick();
    expect(bar.find(".tab-new").attributes("aria-label")).toBe("New tab (Ctrl+T)");
    // the corner is the window buttons' (WindowButtons.vue)
    expect(bar.find("header").classes()).toContain("own");
    bar.unmount();
  });

  it("leaves macOS the room for its own buttons", () => {
    window.sk = fakeSk("darwin").sk;
    const bar = mount(TitleBar);
    expect(bar.find("header").classes()).toContain("mac");
    expect(bar.find("header").classes()).not.toContain("own");
    bar.unmount();
  });
});
