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
  let isLost = false;
  const on = () => ({ isLost: () => isLost, lost: vi.fn(), back: vi.fn(), gone: vi.fn() });
  const goes = (c: HTMLCanvasElement): Event => {
    isLost = true;
    const e = new Event("webglcontextlost", { cancelable: true });
    c.dispatchEvent(e);
    return e;
  };
  const comes = (c: HTMLCanvasElement): void => {
    isLost = false;
    c.dispatchEvent(new Event("webglcontextrestored"));
  };
  beforeEach(() => void (isLost = false));

  it("asks for it back, and says when it hasn't come", () => {
    const [c, h] = [canvas(), on()];
    const watch = watchContext(c, h);
    watch.look(); // it is there
    expect(h.lost).not.toHaveBeenCalled();
    const e = goes(c);
    expect([e.defaultPrevented, h.lost.mock.calls.length]).toEqual([true, 1]);
    vi.advanceTimersByTime(BACK_WITHIN_MS - 1);
    expect(h.gone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.gone).toHaveBeenCalledTimes(1);
    comes(c); // later after all
    expect(h.back).toHaveBeenCalledTimes(1);
    goes(c);
    watch.stop();
    vi.advanceTimersByTime(2 * BACK_WITHIN_MS);
    expect(h.gone).toHaveBeenCalledTimes(1);
  });

  it("nothing is said of one that is back in time", () => {
    const [c, h] = [canvas(), on()];
    watchContext(c, h);
    goes(c);
    vi.advanceTimersByTime(BACK_WITHIN_MS - 1);
    comes(c);
    vi.advanceTimersByTime(9 * BACK_WITHIN_MS);
    expect([h.back.mock.calls.length, h.gone.mock.calls.length]).toEqual([1, 0]);
  });

  it("waits for one that was lost before anybody listened; when that is told after all, it is asked back", () => {
    const [c, h] = [canvas(), on()];
    isLost = true;
    const watch = watchContext(c, h);
    watch.look();
    watch.look();
    vi.advanceTimersByTime(BACK_WITHIN_MS / 2);
    expect(goes(c).defaultPrevented).toBe(true);
    expect(h.lost).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(BACK_WITHIN_MS / 2);
    expect(h.gone).toHaveBeenCalledTimes(1);
  });

  it("one that comes and goes is waited for since the first time it went", () => {
    const [c, h] = [canvas(), on()];
    watchContext(c, h);
    goes(c);
    vi.advanceTimersByTime(BACK_WITHIN_MS / 4);
    c.dispatchEvent(new Event("webglcontextrestored")); // gone again before that was told
    expect(h.back).not.toHaveBeenCalled();
    goes(c);
    vi.advanceTimersByTime(BACK_WITHIN_MS / 4);
    h.back.mockImplementationOnce(() => void (isLost = true)); // while everything was made anew
    comes(c);
    expect([h.back.mock.calls.length, h.lost.mock.calls.length]).toEqual([1, 2]);
    vi.advanceTimersByTime(BACK_WITHIN_MS / 2 - 1);
    expect(h.gone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(h.gone).toHaveBeenCalledTimes(1);
  });

  it("doesn't count the time the window is hidden", () => {
    const [c, h] = [canvas(), on()];
    watchContext(c, h);
    hidden = true;
    goes(c);
    vi.advanceTimersByTime(10 * BACK_WITHIN_MS);
    expect(h.gone).not.toHaveBeenCalled();
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(BACK_WITHIN_MS);
    expect(h.gone).toHaveBeenCalledTimes(1);
  });
});
