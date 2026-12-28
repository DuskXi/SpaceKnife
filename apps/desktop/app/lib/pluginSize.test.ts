import { describe, expect, it } from "vitest";

import { clampPlugin } from "./pluginSize";

const wide = { w: 1600, h: 1000 };
const width = (w: number, room = wide, details = 0) => clampPlugin({ width: w, height: 300 }, room, details).width;
const height = (h: number, room = wide) => clampPlugin({ width: 300, height: h }, room).height;

describe("the size of a plugin's column", () => {
  it("goes up to seven tenths of the window and leaves the picture its least", () => {
    expect([width(100), width(500), width(5000)]).toEqual([280, 500, 1120]);
    expect(width(5000, { w: 900, h: 700 })).toBe(572); // (with the band between the two)
    expect(width(5000, wide, 640)).toBe(632); // the details are there as well
    expect(width(5000, { w: 500, h: 700 })).toBe(280); // no room for both
  });

  it("does the same for the strip at the bottom", () => {
    expect([height(10), height(400), height(5000)]).toEqual([120, 400, 700]);
    expect(height(5000, { w: 1600, h: 600 })).toBe(332);
  });
});
