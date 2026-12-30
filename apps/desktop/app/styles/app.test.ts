// What has to hold between rules of app.css that are far apart in it.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ of: m[1]!.trim(), says: m[2]! }));
const layer = (says: string): number => Number(/z-index:\s*(-?\d+)/.exec(says)?.[1] ?? 0);

describe("many tabs in a small window", () => {
  const says = (of: string) => rules.find((r) => r.of === of)!.says;
  it("don't make the page wider than the window: the settings button stays in it", () => {
    // (a column of its own accord is as wide as the widest row, and the tabs' width is counted in full)
    expect(says(".app")).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(says(".tabs")).toMatch(/min-width:\s*0;.*overflow:\s*hidden/);
  });
  it("leave a new tab's button in sight, over the tabs under it", () => {
    expect(says(".tab-new")).toMatch(/position:\s*sticky; right:\s*0;/);
    expect(says(".tab-new")).not.toContain("transparent");
  });
});

describe("the window's buttons", () => {
  it("lie over all that covers the whole window: a dialog doesn't keep it from being closed", () => {
    const covers = rules.filter((r) => /position:\s*fixed/.test(r.says) && /inset:\s*0\s*(;|$)/.test(r.says));
    expect(covers.map((r) => r.of)).toEqual(expect.arrayContaining([".modal-back", ".pal-layer"]));
    const own = layer(rules.find((r) => r.of === ".window-btns")!.says);
    for (const c of covers) expect(own, c.of).toBeGreaterThan(layer(c.says));
  });
});
