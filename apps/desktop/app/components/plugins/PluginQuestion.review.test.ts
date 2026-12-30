// @vitest-environment happy-dom
// The security review's attacks on what the program asks before a plugin may do something
// (docs/plugins-security-review.md, round 24).
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PluginQuestion from "./PluginQuestion.vue";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", Object.assign(window, { sk: { plugins: { focus: () => undefined } } }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** 用户正在插件的整页标签里连着点，框就在他点的地方冒出来 */
async function clicking(every: number): Promise<number> {
  const w = mount(PluginQuestion, { props: { request: 1, title: "x", yes: "放进删除篮", no: "不放" }, attachTo: document.body });
  await flushPromises();
  const yes = w.find<HTMLButtonElement>("button.primary");
  let at = 0;
  for (let ms = every; ms <= 3000 && !at; ms += every) {
    vi.advanceTimersByTime(every);
    await flushPromises();
    // a disabled button hears no click; the press still reaches the window
    yes.element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    if (!yes.element.disabled) await yes.trigger("click");
    if (w.emitted("answer")) at = ms;
  }
  w.unmount();
  return at;
}

describe("review: a yes is one that was meant", () => {
  it("A nobody says yes in the first half second", async () => {
    const at = await clicking(100);
    expect(at === 0 || at >= 500, `${at}`).toBe(true); // (0: never, as below)
  });

  it("B somebody who goes on clicking has not read it", async () => {
    const at = await clicking(150);
    console.log(`B 每 150 毫秒点一下，第 ${at} 毫秒就算点了「放进删除篮」`);
    expect(at).toBe(0);
  });
});
