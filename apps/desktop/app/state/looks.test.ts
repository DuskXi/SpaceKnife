// @vitest-environment happy-dom
// The settings that change how the picture looks are used as they arrive from the backend, what they were
// before is there again at once, and a value of another version is the default.

import { beforeEach, expect, it } from "vitest";

import { applyTheme, classScheme, SCHEME_KEY } from "@/lib/theme";
import type { SettingsState } from "@/protocol/generated";
import { applySettings } from "@/state/actions";
import { knownMark, MARK_KEY } from "@/state/known";
import { get, resetState } from "@/state/store";

const arrive = (values: Record<string, unknown>) => applySettings({ version: 1, language: "zh-CN", unit_base: 1024, values: { "appearance.theme": "dark", ...values } } as unknown as SettingsState);

beforeEach(() => {
  resetState();
  window.sk = { ...window.sk, setTheme: () => undefined, setLanguage: () => undefined } as unknown as typeof window.sk;
  arrive({});
  applyTheme("dark");
});

it("are used as they arrive", () => {
  expect([classScheme(), knownMark()]).toEqual(["several", "light"]);
  arrive({ [SCHEME_KEY]: "single_teal", [MARK_KEY]: "bar" });
  expect([classScheme(), knownMark()]).toEqual(["single_teal", "bar"]);
  expect(get().settings!.values[SCHEME_KEY]).toBe("single_teal");
  arrive({ [SCHEME_KEY]: "single", [MARK_KEY]: "name" });
  expect([classScheme(), knownMark()]).toEqual(["single", "name"]);
});

it("are the first choice where the value is none of them", () => {
  for (const bad of ["rainbow", "", 3, null, undefined]) {
    arrive({ [SCHEME_KEY]: "single", [MARK_KEY]: "bar" });
    arrive({ [SCHEME_KEY]: bad, [MARK_KEY]: bad });
    expect([classScheme(), knownMark()], String(bad)).toEqual(["several", "light"]);
  }
});
