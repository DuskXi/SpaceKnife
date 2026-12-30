import { describe, expect, it } from "vitest";

import { fillsOf } from "@/treemap/gl";

import { Fade } from "./recolor";

const STRIDE = 8;
/** Instances whose fill (floats 4–7) is `v`. */
const data = (...v: number[]) => Float32Array.from(v.flatMap((x) => [0, 0, 0, 0, x, x, x, 1]));

describe("Fade", () => {
  it("keeps the old fills beside the new instances, those that are new as they are", () => {
    const f = new Fade<string>(STRIDE);
    f.start(data(0.1, 0.2), 2, ["old"]);
    const from = f.fills(data(0.5, 0.6, 0.7), 3)!;
    expect([from[0], from[4], from[8]].map((x) => +x!.toFixed(2))).toEqual([0.1, 0.2, 0.7]);
    expect(f.texts(0.4)).toEqual(["old"]);
    expect(f.texts(0.6)).toBe(null);
    expect(f.over(0.9)).toBe(false);
    expect(f.over(1)).toBe(true);
    expect(f.over(1)).toBe(false); // once
    expect(f.fills(data(0.5), 1)).toBe(null);
  });

  it("does nothing without a picture before", () => {
    const f = new Fade<string>(STRIDE);
    f.start(undefined, 4, ["old"]);
    expect(f.fills(data(0.5), 1)).toBe(null);
    expect(f.texts(0)).toBe(null);
    expect(f.over()).toBe(false);
  });

  it("takes the fills out of the instances", () => {
    expect(Array.from(fillsOf(data(1, 0), 2, STRIDE))).toEqual([1, 1, 1, 1, 0, 0, 0, 1]);
  });
});
