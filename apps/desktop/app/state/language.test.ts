// @vitest-environment happy-dom
// The settings arrive with another interface language: what the backend says in words is asked for
// again, the plugins' too, once; at the start nothing is, as it is all asked for then anyway.

import { beforeEach, expect, it, vi } from "vitest";

const again = vi.hoisted(() => ({ times: 0 }));
vi.mock(import("./plugins"), async (original) => ({ ...(await original()), sayPluginsAgain: () => void again.times++ }));

import type { SettingsState } from "@/protocol/generated";

import { applySettings } from "./actions";
import { get, resetState } from "./store";

const arrive = (language: "zh-CN" | "en") => applySettings({ version: 1, language, unit_base: 1024, values: {} } as unknown as SettingsState);

beforeEach(() => {
  resetState();
  again.times = 0;
  window.sk = { ...window.sk, setTheme: () => undefined, setLanguage: () => undefined } as unknown as typeof window.sk;
});

it("the plugins are said again when the language changes, and only then", () => {
  arrive("en");
  expect([get().lang, again.times]).toEqual(["en", 0]);
  arrive("en");
  expect(again.times).toBe(0);
  arrive("zh-CN");
  expect([get().lang, again.times]).toEqual(["zh-CN", 1]);
  arrive("zh-CN");
  expect(again.times).toBe(1);
});
