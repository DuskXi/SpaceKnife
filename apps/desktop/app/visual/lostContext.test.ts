// @vitest-environment happy-dom
// A context can be lost at any moment: before anything was made in it, and between any two calls.
// Whatever draws goes on as if nothing had happened, draws nothing, and is made again when the
// context is back (GitHub's Mac with an Intel processor, 2026-12-30: the whole interface was gone).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GlRenderer } from "@/treemap/gl";
import { STRIDE as RECT } from "@/treemap/paint";

import { STRIDE as SECTOR } from "./flamePolar/paint";
import { SectorRenderer } from "./flamePolar/sectors";
import { BACK_WITHIN_MS, GlError, link } from "./glContext";
import { Shapes } from "./lit";
import { MarkLayer, type Sheet } from "./markLayer";
import { type Losable, losable } from "./testing/losable";

const canvasOf = (c: Losable): HTMLCanvasElement => Object.assign(document.createElement("canvas"), { getContext: () => c.gl as never });

function sheet(polar: boolean): Sheet {
  const one = new Shapes();
  one.put([0, 0, 9, 9], [1, 1, 1, 1], 0);
  return { shapes: [one], box: { x: 0, y: 0, w: 9, h: 9 }, space: { w: 99, h: 99, gapX: 0, gapY: 0, polar: polar ? { cx: 50, cy: 50, unit: 1 } : null }, dpr: 1 };
}

/** All that each of them does with a context, one thing after the other. */
const ALL: Record<string, (c: Losable) => void> = {
  "a program": (c) => void link(c.gl, "", ""),
  "the treemap and the flame graph": (c) => {
    const r = new GlRenderer(canvasOf(c));
    const p = r.upload(new Float32Array(9 * RECT), 2);
    r.upload(new Float32Array(900 * RECT), 900, p);
    r.recolor(p, new Float32Array(900 * 4));
    r.begin(9, 9, [0, 0, 0]);
    r.draw(p);
    r.recolor(p, null);
    r.recolor(p, new Float32Array(900 * 4));
    r.dispose(p);
  },
  "the polar flame graph": (c) => {
    const r = new SectorRenderer(c.gl);
    const p = r.upload(new Float32Array(9 * SECTOR), 2);
    r.upload(new Float32Array(900 * SECTOR), 900, p);
    r.recolor(p, new Float32Array(900 * 4));
    r.use(9, 9, 4, 4);
    r.draw(p, [0, 1, 0, 1]);
    r.recolor(p, null);
    r.dispose(p);
  },
  "what is lit": (c) => {
    const m = new MarkLayer(canvasOf(c), () => undefined);
    m.warm(false);
    for (const polar of [false, true, false]) {
      m.draw(sheet(polar));
      m.busy();
    }
    m.rest();
    m.draw(sheet(true));
    m.drop();
  },
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a context that is lost", () => {
  it.each(["createProgram", "createShader"])("%s gives nothing: no program, and no mistake", (name) => {
    const c = losable({ [name]: () => ((c.lost = true), null) });
    expect(link(c.gl, "", "")).toBeNull();
  });

  it("no program when it was lost from the start", () => {
    const c = losable();
    c.lost = true;
    expect(link(c.gl, "", "")).toBeNull();
  });

  it("no program when it goes while that is linked, whatever the driver says of it", () => {
    const c = losable({ linkProgram: () => void (c.lost = true) });
    expect(link(c.gl, "", "")).toBeNull();
  });

  it.each(["createProgram", "createShader"])("but %s that gives nothing in one that is there is said", (name) => {
    let e: unknown;
    try {
      link(losable({ [name]: () => null }).gl, "", "");
    } catch (err) {
      e = err;
    }
    expect(e).toBeInstanceOf(GlError);
    expect(e).toMatchObject({ how: "broken" });
  });

  it.each(Object.keys(ALL))("%s: at any moment", (what) => {
    let after = 0;
    for (; ; after++) {
      const c = losable();
      c.after = after;
      expect(() => ALL[what]!(c), `lost after ${after} calls`).not.toThrow();
      if (!c.lost) break;
      expect(after).toBeLessThan(1000);
    }
    expect(after).toBeGreaterThan(8); // (it really was lost in the middle)
  });
});

describe("what is lit, in a context that is lost", () => {
  const drawn = (c: Losable) => c.done.filter((name) => name === "drawArraysInstanced").length;

  it("is drawn when that is back", () => {
    const [c, failed] = [losable(), vi.fn()];
    c.lost = true;
    const canvas = canvasOf(c);
    const m = new MarkLayer(canvas, failed);
    m.draw(sheet(true));
    vi.advanceTimersByTime(BACK_WITHIN_MS - 1);
    c.lost = false;
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(drawn(c)).toBe(1);
    vi.advanceTimersByTime(9 * BACK_WITHIN_MS);
    expect(failed).not.toHaveBeenCalled();
  });

  it("is said not to be there when nobody told that it went, and that it is again", () => {
    const [c, failed] = [losable(), vi.fn()];
    c.lost = true;
    const canvas = canvasOf(c);
    const m = new MarkLayer(canvas, failed);
    m.draw(sheet(false));
    vi.advanceTimersByTime(BACK_WITHIN_MS);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0]![0]).toMatchObject({ how: "lost" });
    c.lost = false;
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    expect(failed).toHaveBeenLastCalledWith(null);
    expect(drawn(c)).toBe(1);
  });
});
