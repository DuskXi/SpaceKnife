// @vitest-environment happy-dom
// The settings that are chosen by their look: each choice has a sample in the colours the picture would
// have, the user's own included, and a choice is saved as it is made.

import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, expect, it } from "vitest";

import { familyOf, foldsOf, tintOf } from "@/lib/classShades";
import { applyClassScheme, applyTheme, CLASS_SCHEMES, paletteOf, SCHEME_KEY } from "@/lib/theme";
import type { FilterVocab, SettingMeta, SettingsState } from "@/protocol/generated";
import { MARK_KEY } from "@/state/known";
import { resetState, set } from "@/state/store";
import { KNOWN_MARKS } from "@/visual/known";

import SettingLook from "./SettingLook.vue";
import SettingRow from "./SettingRow.vue";

const meta = (key: string, values: readonly string[]) => ({ key, control: "segmented", name: "名字", description: "说明", options: values.map((v) => ({ value: v, label: `名字 ${v}`, reason: "" })), enabled: true, reason: "", applies: "now", depends: null }) as unknown as SettingMeta;
const hex = (css: string) => {
  const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(css);
  return (m ? `#${m.slice(1).map((x) => Number(x).toString(16).padStart(2, "0")).join("")}` : css).toUpperCase();
};
const paint = (el: { attributes(n: string): string | undefined }) => hex(/background: ?([^;]+)/.exec(el.attributes("style") ?? "")![1]!.trim());

beforeEach(() => {
  resetState();
  set({ conn: "ready", settings: { values: {} } as unknown as SettingsState, vocab: { classes: [{ id: "game", name: "游戏", color: "#336699", color_light: "" }] } as unknown as FilterVocab });
});
afterEach(() => {
  applyTheme("dark");
  applyClassScheme("several");
});

it("shows each scheme in its own colours, whichever is in use", () => {
  for (const inUse of CLASS_SCHEMES)
    for (const theme of ["dark", "light"] as const) {
      applyTheme(theme);
      applyClassScheme(inUse);
      const w = mount(SettingLook, { props: { meta: meta(SCHEME_KEY, CLASS_SCHEMES), value: inUse, disabled: false, describedBy: "d" } });
      const rows = w.findAll('[role="radio"]');
      expect(rows.map((r) => r.attributes("aria-checked"))).toEqual(CLASS_SCHEMES.map((s) => String(s === inUse)));
      CLASS_SCHEMES.forEach((scheme, i) => {
        const T = paletteOf(scheme).treemap;
        // image, exec, data, game
        const parts = rows[i]!.findAll(".sl-part");
        const exec = T.class.exec;
        expect(paint(parts[1]!.find(".file")), `${scheme} ${theme}`).toBe(exec.toUpperCase());
        expect(paint(parts[1]!.find(".fold"))).toBe((scheme === "several" ? tintOf(T.collapsed, familyOf("exec", exec, false, scheme)[2]!) : foldsOf("exec", exec, false, scheme)[0]!).toUpperCase());
        // the user's own colour of a class, in the theme it was picked for
        expect(paint(parts[3]!.find(".file"))).toBe(theme === "dark" ? "#336699" : T.class.game.toUpperCase());
      });
    }
});

it("shows each mark on a folder's header", () => {
  const w = mount(SettingLook, { props: { meta: meta(MARK_KEY, KNOWN_MARKS), value: "bar", disabled: false, describedBy: "d" } });
  const rows = w.findAll('[role="radio"]');
  expect(rows.map((r) => [r.find(".light").exists(), r.find(".bar").exists(), r.find(".words").text()])).toEqual([
    [true, false, "Steam 游戏库"],
    [false, true, "Steam 游戏库"],
    [false, false, "Steam 游戏库"],
  ]);
});

it("saves a choice as it is made, by the pointer and by the keys, and only another one", async () => {
  const w = mount(SettingLook, { props: { meta: meta(SCHEME_KEY, CLASS_SCHEMES), value: "single", disabled: false, describedBy: "d" }, attachTo: document.body });
  const rows = w.findAll('[role="radio"]');
  await rows[1]!.trigger("click");
  expect(w.emitted("save")).toBeUndefined();
  await rows[2]!.trigger("click");
  await rows[1]!.trigger("keydown", { key: "ArrowUp" });
  await rows[2]!.trigger("keydown", { key: "ArrowDown" });
  expect(w.emitted("save")).toEqual([["single_teal"], ["several"], ["several"]]);
  // one stop for the Tab key
  expect(rows.map((r) => r.attributes("tabindex"))).toEqual(["-1", "0", "-1"]);
  await w.setProps({ disabled: true });
  await rows[1]!.trigger("keydown", { key: "ArrowUp" });
  expect(w.emitted("save")).toHaveLength(3);
  w.unmount();
});

it("is what the settings page has for these two, and for no other", () => {
  for (const [key, look] of [[SCHEME_KEY, true], [MARK_KEY, true], ["appearance.class_level", false]] as const)
    expect(mount(SettingRow, { props: { meta: meta(key, ["several", "single"]) } }).find(".set-looks").exists(), key).toBe(look);
});
