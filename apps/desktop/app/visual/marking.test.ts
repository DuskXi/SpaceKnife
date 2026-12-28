// Marks on their way in and out (marking.ts): drawn once per change, then only faded; what a pointer
// runs over faster than the GPU draws is left out; the labels grow faint and come back once each.

import { beforeEach, describe, expect, it, vi } from "vitest";

import { Shapes } from "./lit";
import { HOLD_MS, Marking, REST_MS } from "./marking";
import type { MarkLayer, Sheet } from "./markLayer";
import { HINT_FADE_MS, HINT_HOLD_MS, MARK_FADE_MS, type MarkSet } from "./marks";

const el = () => ({ style: {} as Record<string, string> }) as unknown as HTMLElement;
const setOf = (light: boolean, how: number[], shapes = new Shapes(), more: Partial<MarkSet> = {}, at = 10) => {
  shapes.put([at, 10, at + 20, 30], [1, 1, 1, 1], 1);
  return marksWith(light, how, shapes, more);
};
const marksWith = (light: boolean, how: number[], shapes: Shapes, more: Partial<MarkSet>) =>
  ({ light, dpr: 1, space: { w: 100, h: 100, gapX: 2, gapY: 2, polar: null }, rows: how.flatMap((h, i) => (h === 1 ? [i] : [])), how: Uint8Array.from(how), shapes, box: { x: 10, y: 10, w: 20, h: 20 }, tier: 1, marks: [], chips: [], left: [], boxes: [], veiled: true, ...more }) as unknown as MarkSet;

function setup() {
  const drawn: Sheet[] = [];
  const layer = { busy: vi.fn(() => false), draw: vi.fn((s: Sheet) => void drawn.push(s)), rest: vi.fn(), drop: vi.fn() };
  const want: { full: ((s: Shapes) => MarkSet) | null; light: ((s: Shapes) => MarkSet) | null; held?: object; after?: MarkSet } = { full: null, light: null };
  const canvas = el();
  const veil = { full: el(), light: el() };
  const hooks = { make: vi.fn((light: boolean, _now: unknown, out: Shapes) => ({ set: (light ? want.light : want.full)?.(out) ?? null, held: light ? want.held : undefined, after: light ? want.after : undefined })), again: vi.fn(), shown: vi.fn(), labels: vi.fn(), level: vi.fn() };
  const m = new Marking(layer as unknown as MarkLayer, canvas, veil, hooks);
  return { m, layer, drawn, want, canvas, veil, hooks, seen: () => Number(canvas.style.opacity ?? 0) };
}

describe("marks coming and going", () => {
  beforeEach(() => void vi.useFakeTimers());

  it("are drawn once and then only faded, and the memory goes back after a while", () => {
    const { m, layer, want, seen, veil, hooks } = setup();
    want.light = (s) => setOf(true, [1, 0, 0], s);
    m.ask();
    expect(m.step(0, false)).toBe(true);
    expect(seen()).toBe(0);
    m.step(HINT_FADE_MS / 2, false);
    expect(seen()).toBeGreaterThan(0.5);
    expect(m.step(HINT_FADE_MS, false)).toBe(false);
    expect([seen(), veil.light.style.opacity, veil.full.style.visibility]).toEqual([1, "1", "hidden"]);
    expect(layer.draw).toHaveBeenCalledTimes(1);
    want.light = null;
    m.ask();
    let now = 1000;
    while (m.step(now, false)) now += 8;
    expect(now).toBeGreaterThanOrEqual(1000 + HINT_HOLD_MS + HINT_FADE_MS);
    expect(seen()).toBe(0);
    expect(layer.draw).toHaveBeenCalledTimes(1);
    expect(hooks.shown).toHaveBeenLastCalledWith(null, null);
    expect(layer.rest).not.toHaveBeenCalled();
    vi.advanceTimersByTime(REST_MS);
    expect(layer.rest).toHaveBeenCalledTimes(1);
  });

  it("leave out what came while the GPU was still at it", () => {
    const { m, layer, drawn, want } = setup();
    const show = (n: number) => ((want.light = (s) => setOf(true, [n % 2, 1], s, { box: { x: n, y: 0, w: 5, h: 5 } }, n)), m.ask());
    show(1);
    m.step(0, false);
    layer.busy.mockReturnValue(true);
    for (let n = 2; n < 9; n++) {
      show(n);
      expect(m.step(n * 5, false)).toBe(true); // to be asked again
    }
    expect(drawn).toHaveLength(1);
    layer.busy.mockReturnValue(false);
    m.step(60, false);
    expect(drawn.map((s) => s.box.x)).toEqual([1, 8]);
  });

  it("don't go out between two rows", () => {
    const { m, want, seen, hooks } = setup();
    const on = () => ((want.light = (s) => setOf(true, [1, 0], s)), m.ask());
    on();
    m.step(0, false);
    m.step(200, false);
    const labels = hooks.labels.mock.calls.length;
    want.light = null;
    m.ask();
    m.step(210, false);
    expect([seen(), hooks.labels.mock.calls.length]).toEqual([1, labels]);
    on();
    m.step(210 + HINT_HOLD_MS / 2, false);
    m.step(400, false);
    expect(seen()).toBe(1);
  });

  it("make the labels of the rest faint, once, and give them back", () => {
    const { m, want, hooks } = setup();
    want.light = (s) => setOf(true, [1, 0, 2], s);
    m.ask();
    m.step(0, false);
    expect(hooks.labels).toHaveBeenCalledTimes(1);
    const [lit, dark, near] = [0, 1, 2].map((r) => m.shade!(r)) as [number, number, number];
    expect(lit).toBe(1);
    expect(dark).toBeLessThan(near);
    expect(near).toBeLessThan(1);
    expect(m.shade!(-2)).toBe(dark); // the zoom root's, as it isn't lit
    m.step(100, false);
    want.light = null;
    m.ask();
    for (let now = 110; m.step(now, false); ) now += 10;
    expect(hooks.labels).toHaveBeenCalledTimes(2);
    expect(m.shade).toBeUndefined();
  });

  it("keep the full ones while the light ones come and go over them", () => {
    const { m, drawn, want, seen, veil } = setup();
    want.full = (s) => setOf(false, [1, 0, 0], s);
    m.ask();
    m.step(0, false);
    m.step(MARK_FADE_MS, false);
    want.light = (s) => setOf(true, [0, 1, 0], s, {}, 50);
    m.ask();
    m.step(1000, false);
    expect(seen()).toBe(1);
    expect(drawn.at(-1)!.shapes).toHaveLength(2);
    m.step(1100, false);
    want.light = null;
    m.ask();
    for (let now = 1200; m.step(now, false); ) now += 10;
    expect([seen(), drawn.at(-1)!.shapes.length, veil.full.style.opacity, veil.light.style.opacity]).toEqual([1, 1, "1", "0"]);
  });

  it("stay as they are while pictures come one after the other: a disk that is written to", () => {
    const { m, layer, want, seen, hooks } = setup();
    want.light = (s) => setOf(true, [1, 0, 0], s);
    m.ask();
    m.step(0, false);
    m.step(200, false);
    const labels = hooks.labels.mock.calls.length;
    for (let now = 210; now < 3000; now += 90) {
      m.ask(); // a new picture, in which it is where it was
      expect(m.step(now, false)).toBe(false);
      expect(seen()).toBe(1);
    }
    expect([layer.draw.mock.calls.length, hooks.labels.mock.calls.length]).toEqual([1, labels]);
    // it has moved: drawn there, neither gone nor coming in again
    want.light = (s) => setOf(true, [0, 1, 0], s, {}, 40);
    m.ask();
    expect(m.step(3000, false)).toBe(false);
    expect([seen(), layer.draw.mock.calls.length, hooks.labels.mock.calls.length]).toEqual([1, 2, labels + 1]);
  });

  it("of a plugin stay as well, and so do both at once", () => {
    const { m, layer, want, canvas, veil, hooks } = setup();
    const seen = (i = 0) => Number([canvas, veil.full, veil.light][i]!.style.opacity ?? 0);
    want.full = (s) => setOf(false, [1, 1, 0, 0], s);
    m.ask();
    for (let now = 0; m.step(now, false); ) now += 10;
    for (const both of [false, true]) {
      if (both) {
        want.light = (s) => setOf(true, [0, 0, 1, 0], s, {}, 70);
        m.ask();
        for (let now = 5000; m.step(now, false); ) now += 10;
      }
      const [drawn, labels] = [layer.draw.mock.calls.length, hooks.labels.mock.calls.length];
      const veils = [seen(1), seen(2)];
      for (let now = 10_000; now < 14_000; now += 100) {
        m.ask();
        expect(m.step(now, false)).toBe(false);
        expect([seen(), seen(1), seen(2)]).toEqual([1, ...veils]);
      }
      expect([layer.draw.mock.calls.length, hooks.labels.mock.calls.length]).toEqual([drawn, labels]);
    }
    // one of the two has moved: drawn once, neither goes out or comes in again
    const drawn = layer.draw.mock.calls.length;
    want.full = (s) => setOf(false, [1, 1, 0, 0], s, {}, 14);
    m.ask();
    expect(m.step(20_000, false)).toBe(false);
    expect([seen(), seen(1), layer.draw.mock.calls.length]).toEqual([1, 1, drawn + 1]);
  });

  it("stay for a second when it isn't known what they are now, and go only then", () => {
    const { m, want, seen, hooks } = setup();
    const lit = (s: Shapes) => setOf(true, [1, 0], s);
    want.light = lit;
    m.ask();
    m.step(0, false);
    m.step(200, false);
    // numbered anew; pictures go on coming
    want.held = {};
    for (let now = 300; now < 300 + HOLD_MS; now += 70) {
      m.ask();
      m.step(now, false);
      expect(seen()).toBe(1);
    }
    // an answer, late again: another second
    want.held = {};
    m.ask();
    m.step(1290, false);
    m.ask();
    m.step(1290 + HOLD_MS - 10, false);
    expect(seen()).toBe(1);
    // none at all: the clock itself asks
    vi.advanceTimersByTime(HOLD_MS + 5);
    expect(hooks.again).toHaveBeenCalledTimes(1);
    m.ask();
    let now = 1290 + HOLD_MS + 1;
    while (m.step(now, false)) now += 8;
    expect(seen()).toBe(0);
    m.ask(); // the next picture doesn't bring them back
    m.step(now + 50, false);
    expect(seen()).toBe(0);
    // it is known: there again
    want.held = undefined;
    m.ask();
    m.step(now + 100, false);
    m.step(now + 300, false);
    expect(seen()).toBe(1);
  });

  it("are after that second what is left of them", () => {
    const { m, want, seen, hooks } = setup();
    want.light = (s) => setOf(true, [1, 1], s);
    m.ask();
    m.step(0, false);
    m.step(200, false);
    want.held = {};
    want.after = setOf(true, [1, 0], new Shapes(), {}, 60);
    m.ask();
    m.step(300, false);
    const old = hooks.shown.mock.calls.at(-1)![1];
    expect(old).not.toBe(want.after);
    m.ask();
    m.step(300 + HOLD_MS, false);
    expect([seen(), hooks.shown.mock.calls.at(-1)![1]]).toEqual([1, want.after]);
  });

  it("go when they are known to be nowhere", () => {
    const { m, want, seen } = setup();
    want.light = (s) => setOf(true, [1, 0], s);
    want.held = {};
    m.ask();
    m.step(0, false);
    m.step(200, false);
    want.light = null;
    want.held = undefined;
    m.ask();
    for (let now = 300; m.step(now, false); ) now += 10;
    expect(seen()).toBe(0);
  });

  it("are there at once under reduced motion, gone at once with the picture, and need no veil to say 'somewhere here'", () => {
    const { m, want, seen, veil, hooks } = setup();
    want.light = (s) => setOf(true, [0, 0], s, { veiled: false });
    m.ask();
    expect(m.step(0, true)).toBe(false);
    expect([seen(), veil.light.style.opacity, m.shade]).toEqual([1, "0", undefined]);
    m.cut();
    expect(seen()).toBe(0);
    expect(hooks.shown).toHaveBeenLastCalledWith(null, null);
  });
});
