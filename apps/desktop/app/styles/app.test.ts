// What has to hold between rules of app.css that are far apart in it.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "app.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ of: m[1]!.trim(), says: m[2]! }));
const layer = (says: string): number => Number(/z-index:\s*(-?\d+)/.exec(says)?.[1] ?? 0);

describe("the window's buttons", () => {
  it("lie over all that covers the whole window: a dialog doesn't keep it from being closed", () => {
    const covers = rules.filter((r) => /position:\s*fixed/.test(r.says) && /inset:\s*0\s*(;|$)/.test(r.says));
    expect(covers.map((r) => r.of)).toEqual(expect.arrayContaining([".modal-back", ".pal-layer"]));
    const own = layer(rules.find((r) => r.of === ".window-btns")!.says);
    for (const c of covers) expect(own, c.of).toBeGreaterThan(layer(c.says));
    // (they are only that high as long as nothing they are in is a layer of its own)
    for (const of of [".titlebar", ".app"]) for (const r of rules.filter((x) => x.of === of)) expect(r.says).not.toMatch(/z-index|transform|filter|opacity|isolation|contain/);
  });
});
