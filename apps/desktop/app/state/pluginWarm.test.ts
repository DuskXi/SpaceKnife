// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SkApi } from "@/shared/api";
import { noteForWarm, resetWarm, warmWhenQuiet } from "@/state/pluginWarm";
import { get, resetState, set } from "@/state/store";

const warm = vi.fn(async (_: object) => "");
beforeEach(() => {
  resetState();
  resetWarm();
  localStorage.clear();
  warm.mockClear();
  vi.useFakeTimers();
  window.sk = { plugins: { warm } } as unknown as SkApi;
  set({ pluginOffers: [{ id: "a" }] as never });
});
afterEach(() => vi.useRealTimers());

it("is done once, when the user is at nothing and no scan runs", () => {
  warmWhenQuiet();
  vi.advanceTimersByTime(3000);
  noteForWarm();
  set({ scans: { s: { state: "scanning" } } as never });
  vi.advanceTimersByTime(20_000);
  expect(warm).not.toHaveBeenCalled();
  set({ scans: { s: { state: "done" } } as never });
  vi.advanceTimersByTime(1000);
  expect(warm).toHaveBeenCalledTimes(1);
  // out of sight but for a corner
  expect(warm.mock.calls[0]![0]).toEqual({ x: window.innerWidth - 4, y: window.innerHeight - 4, width: 320, height: 600 });
  warmWhenQuiet();
  vi.advanceTimersByTime(60_000);
  expect(warm).toHaveBeenCalledTimes(1);
});

it("tells the user when the program ended over a plugin the last time", async () => {
  const say = async (news: string) => {
    resetWarm();
    set({ toast: null });
    warm.mockResolvedValueOnce(news);
    warmWhenQuiet();
    await vi.advanceTimersByTimeAsync(7000);
    return get().toast ?? "";
  };
  expect(await say("")).toBe("");
  expect(await say("ended")).toContain("上次打开插件时程序意外停了");
  // once, however often the program is started before the next plugin; then it is another time
  expect(await say("ended")).toBe("");
  expect(await say("")).toBe("");
  expect(await say("ended")).toContain("上次打开插件时程序意外停了");
});

it("is not when a plugin was opened before, nor in a window without plugins", () => {
  warmWhenQuiet();
  set({ plugin: { id: "a" } as never });
  vi.advanceTimersByTime(2000);
  set({ plugin: null });
  vi.advanceTimersByTime(60_000);
  resetWarm();
  window.sk = {} as SkApi;
  warmWhenQuiet();
  vi.advanceTimersByTime(60_000);
  expect(warm).not.toHaveBeenCalled();
});
