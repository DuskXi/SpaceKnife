// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BACK_WITHIN_MS, GlError, link, watchContext, webgl2 } from "./glContext";

const thrown = (f: () => unknown): unknown => {
  try {
    return void f();
  } catch (e) {
    return e;
  }
};

describe("webgl2", () => {
  it("says what the browser says when there is no context", () => {
    const canvas = document.createElement("canvas");
    canvas.getContext = (() => {
      canvas.dispatchEvent(Object.assign(new Event("webglcontextcreationerror"), { statusMessage: "GPU access is off" }));
      return null;
    }) as never;
    expect(thrown(() => webgl2(canvas))).toMatchObject({ how: "none", message: "GPU access is off" });
    canvas.getContext = (() => null) as never;
    const e = thrown(() => webgl2(canvas));
    expect(e).toBeInstanceOf(GlError);
    expect((e as GlError).message).not.toBe("");
  });
});

describe("link", () => {
  const gl = (linked: boolean, lost = false) =>
    new Proxy({}, { get: (_t, k) => ({ getProgramParameter: () => linked, isContextLost: () => lost, getShaderInfoLog: () => "", getProgramInfoLog: () => "no varyings" })[k as string] ?? (() => ({})) }) as WebGL2RenderingContext;

  it("fails with the driver's words, but not because the context is lost", () => {
    expect(thrown(() => link(gl(false), "", ""))).toMatchObject({ how: "broken", message: "no varyings" });
    expect(thrown(() => link(gl(false, true), "", ""))).toBeUndefined();
    expect(thrown(() => link(gl(true), "", ""))).toBeUndefined();
  });
});

describe("watchContext", () => {
  const canvas = () => document.createElement("canvas");
  let hidden = false;
  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const on = () => ({ lost: vi.fn(), back: vi.fn(), gone: vi.fn() });

  it("asks for it back, and says when it hasn't come", () => {
    const [c, h] = [canvas(), on()];
    const stop = watchContext(c, h);
    const e = new Event("webglcontextlost", { cancelable: true });
    c.dispatchEvent(e);
    expect([e.defaultPrevented, h.lost.mock.calls.length]).toEqual([true, 1]);
    vi.advanceTimersByTime(BACK_WITHIN_MS - 1);
    expect(h.gone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.gone).toHaveBeenCalledTimes(1);
    c.dispatchEvent(new Event("webglcontextrestored")); // later after all
    expect(h.back).toHaveBeenCalledTimes(1);
    c.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    stop();
    vi.advanceTimersByTime(2 * BACK_WITHIN_MS);
    expect(h.gone).toHaveBeenCalledTimes(1);
  });

  it("doesn't count the time the window is hidden", () => {
    const [c, h] = [canvas(), on()];
    watchContext(c, h);
    hidden = true;
    c.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    vi.advanceTimersByTime(10 * BACK_WITHIN_MS);
    expect(h.gone).not.toHaveBeenCalled();
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(BACK_WITHIN_MS);
    expect(h.gone).toHaveBeenCalledTimes(1);
  });
});
