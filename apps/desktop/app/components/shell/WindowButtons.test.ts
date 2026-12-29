// @vitest-environment happy-dom
// The window's own buttons drive the window through window.sk, whatever lies over its page.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

import { setLang } from "@/lib/i18n";
import type { SkApi } from "@/shared/api";

import WindowButtons from "./WindowButtons.vue";

function fakeSk(platform: SkApi["platform"] = "win32") {
  let onMax: ((m: boolean) => void) | null = null;
  const sk = {
    platform,
    host: "app",
    window: {
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      close: vi.fn(),
      isMaximized: vi.fn(async () => false),
      onMaximized: (cb: (m: boolean) => void) => ((onMax = cb), () => (onMax = null)),
    },
  };
  return { sk: sk as unknown as SkApi, maximize: (m: boolean) => onMax?.(m) };
}

describe("WindowButtons", () => {
  afterEach(() => setLang("zh-CN"));

  it("close, minimize and maximize the window", async () => {
    const { sk, maximize } = fakeSk();
    window.sk = sk;
    const w = mount(WindowButtons);
    await w.find(".close").trigger("click");
    expect(sk.window.close).toHaveBeenCalled();
    maximize(true);
    await nextTick();
    expect(w.find("button:nth-child(2)").attributes("aria-label")).toBe("还原");
    // the language is reactive: the labels follow without a remount
    setLang("en");
    await nextTick();
    expect(w.find(".close").attributes("aria-label")).toBe("Close");
    // the focus stays where it is, in a dialog say
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    w.find(".close").element.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    w.unmount();
  });

  it("are macOS's own there", () => {
    window.sk = fakeSk("darwin").sk;
    const w = mount(WindowButtons);
    expect(w.find(".window-btns").exists()).toBe(false);
    w.unmount();
  });

  it("are no part of the page that a dialog makes inert", () => {
    const shell = readFileSync(join(import.meta.dirname, "../AppShell.vue"), "utf8");
    const page = shell.slice(shell.indexOf('<div class="app" :inert='), shell.indexOf("\n  </div>"));
    expect(page).toContain("<TitleBar />");
    expect(page).not.toContain("<WindowButtons");
    expect(shell).toContain("\n  <WindowButtons />");
  });
});
