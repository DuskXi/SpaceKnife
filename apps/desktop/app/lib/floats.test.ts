// @vitest-environment happy-dom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { covered, FLOATS } from "./floats";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });

function put(cls: string, b: ReturnType<typeof box>): HTMLElement {
  const e = document.createElement("div");
  e.className = cls;
  e.getBoundingClientRect = () => ({ ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b });
  document.body.append(e);
  return e;
}

describe("what floats over a plugin's view", () => {
  afterEach(() => document.body.replaceChildren());

  // a new layer that isn't in the list would be drawn behind a plugin's view
  it("names every layer of the style sheets", () => {
    const dir = join(__dirname, "../styles");
    const css = readdirSync(dir).filter((f) => f.endsWith(".css")).map((f) => readFileSync(join(dir, f), "utf8")).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
    const layers = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => Number(/z-index:\s*(\d+)/.exec(body!)?.[1] ?? 0) >= 30 || /position:\s*fixed/.test(body!));
    expect(layers.length).toBeGreaterThan(8);
    for (const [, selector] of layers) {
      const name = selector!.trim();
      expect(FLOATS.some((f) => name.split(",").every((s) => new RegExp(`${f.replace(".", "\\.")}(?![\\w-])`).test(s))), name).toBe(true);
    }
  });

  it("covers what it overlaps, and nothing beside it", () => {
    const place = box(800, 100, 1200, 700);
    expect(covered(place)).toBe(false);
    const menu = put("ctxmenu", box(500, 100, 772, 400));
    expect(covered(place)).toBe(false);
    menu.remove();
    put("ctxmenu", box(700, 100, 972, 400));
    expect(covered(place)).toBe(true);
    document.body.replaceChildren();
    put("menu", box(0, 0, 0, 0)); // in the page, not shown
    expect(covered(place)).toBe(false);
  });
});
