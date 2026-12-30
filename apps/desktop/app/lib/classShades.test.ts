import { afterEach, describe, expect, it } from "vitest";

import type { ThemeName } from "@design/tokens";

import { applyTheme, palette } from "@/lib/theme";
import { rgba } from "@/treemap/paint";
import { toLch } from "@/visual/oklch";

import { BUDGET, counted, familyOf, homeSlots, labelContrast, shade, ShadeBook, type ShadeInput, tintOf, total } from "./classShades";
import { NONE } from "./classTree";
import { testTree } from "./testing/classTree";

const tree = testTree();
const classHexes = () => palette().treemap.class as Record<string, string>;
const family = (top: number) => familyOf(tree.at(top)!.id, classHexes()[tree.at(top)!.id]!, false);
const at = (id: string, level: 2 | 3) => {
  const i = tree.index(id, level);
  expect(i, id).toBeGreaterThanOrEqual(0);
  return i;
};
const weigh = (level: 2 | 3, sizes: Record<string, number>) => new Map(Object.entries(sizes).map(([id, b]) => [at(id, level), b]));
const run = (book: ShadeBook, level: 2 | 3, sizes: Record<string, number>, only = NONE) => shade({ tree, book, level, weights: weigh(level, sizes), family, only } satisfies ShadeInput);

afterEach(() => void applyTheme("dark"));

describe.each(["dark", "light"] as ThemeName[])("%s", (theme) => {
  it("keeps every hue of a class readable, the user's own colours' too", () => {
    applyTheme(theme);
    for (const top of tree.nodes.filter((n) => n.level === 1)) for (const hex of familyOf(top.id, classHexes()[top.id]!, false)) expect(labelContrast(hex), `${top.id} ${hex}`).toBeGreaterThanOrEqual(4.5);
    for (const mine of ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#808080", "#101010", "#F8F8F8", "#C71585"]) {
      const [base, ...shades] = familyOf("code", mine, true);
      expect(base).toBe(mine);
      expect(new Set(shades).size).toBe(4);
      for (const s of shades) {
        expect(labelContrast(s), `${mine} ${s}`).toBeGreaterThanOrEqual(4.5);
        expect(Math.abs(toLch(rgba(s))[0] - toLch(rgba(mine))[0]), `${mine} ${s}`).toBeGreaterThan(0.03);
      }
    }
  });

  it("tints a folded folder no more than its label can be read on", () => {
    applyTheme(theme);
    const T = palette().treemap;
    for (const top of tree.nodes.filter((n) => n.level === 1))
      for (const hex of familyOf(top.id, classHexes()[top.id]!, false)) {
        const out = tintOf(T.collapsed, hex);
        expect(labelContrast(out), `${top.id} ${hex} ${out}`).toBeGreaterThanOrEqual(4.5);
      }
  });
});

describe("groups", () => {
  it("each have a slot of their own in their class", () => {
    const home = homeSlots(tree);
    for (const [i, n] of tree.nodes.entries()) {
      if (n.level !== 1) continue;
      const slots = tree.children(i).map((g) => home[g]!);
      expect(new Set(slots).size, n.id).toBe(slots.length);
      expect(Math.min(...slots), n.id).toBe(0);
    }
  });

  it("get their colour when they take a real part of the picture, else stay in their class's", () => {
    const s = run(new ShadeBook(tree), 2, { "code/source": 50, "code/build": 48, "code/vcs": 1 });
    const code = family(tree.index("code", 1));
    expect(s.hex(at("code/source", 2))).toBe(code[0]);
    expect(s.hex(at("code/build", 2))).toBe(code[1]);
    expect(s.hex(at("code/vcs", 2))).toBe(code[0]);
    expect([...s.own].map((n) => tree.at(n)!.id).sort()).toEqual(["code/build", "code/source"]);
  });

  it("never more than twelve at once, the larger first", () => {
    const all = Object.fromEntries(tree.nodes.filter((n) => n.level === 2).map((n, i) => [n.id, 1000 - i]));
    const s = run(new ShadeBook(tree), 2, all);
    const weights = new Map(Object.entries(all).map(([id, b]) => [at(id, 2), b]));
    const used = counted(weights, total(weights), s.hex);
    expect(used).toBeLessThanOrEqual(BUDGET);
    expect(used).toBeGreaterThan(9);
  });

  it("keep their colour for the rest of the scan, however small they get", () => {
    const book = new ShadeBook(tree);
    const vcs = at("code/vcs", 2);
    const zoomed = run(book, 2, { "code/vcs": 90, "code/source": 10 }).hex(vcs);
    expect(zoomed).toBe(family(tree.index("code", 1))[3]);
    // back out, where it is next to nothing
    expect(run(book, 2, { "code/vcs": 1, "video/film": 1000 }).hex(vcs)).toBe(zoomed);
    // another scan starts afresh
    expect(run(new ShadeBook(tree), 2, { "code/vcs": 1, "video/film": 1000 }).hex(vcs)).toBe(family(tree.index("code", 1))[0]);
  });
});

describe("kinds", () => {
  const langs = { "code/rust": 50, "code/python": 40, "code/typescript": 30, "code/csharp": 20, "code/cpp": 15, "code/go": 12, "code/java": 10 };

  it("the largest of a group has its group's colour, others the hues that are free", () => {
    const s = run(new ShadeBook(tree), 3, { ...langs, "code/native": 60 });
    const code = family(tree.index("code", 1));
    expect(s.hex(at("code/rust", 3))).toBe(code[0]);
    expect(s.hex(at("code/native", 3))).toBe(code[1]);
    const own = [...s.own].filter((n) => tree.at(tree.up(n, 1))!.id === "code");
    expect(own.length).toBe(5);
    expect(new Set(own.map(s.hex)).size).toBe(5);
    // no colour is left: with the hand-written code
    expect(s.hex(at("code/java", 3))).toBe(code[0]);
  });

  it("stay the same from picture to picture as long as they can", () => {
    const book = new ShadeBook(tree);
    const first = run(book, 3, langs);
    const before = Object.keys(langs).map((k) => first.hex(at(k, 3)));
    run(book, 3, { "code/python": 5, "code/typescript": 80 });
    const again = run(book, 3, langs);
    expect(Object.keys(langs).map((k) => again.hex(at(k, 3)))).toEqual(before);
  });

  it("give a hue on where what had it is not in the picture", () => {
    const book = new ShadeBook(tree);
    run(book, 3, langs);
    const s = run(book, 3, { "code/go": 50, "code/java": 50, "code/rust": 40 });
    expect(new Set([s.hex(at("code/go", 3)), s.hex(at("code/java", 3)), s.hex(at("code/rust", 3))]).size).toBe(3);
  });

  it("weights and checkpoints differ", () => {
    const s = run(new ShadeBook(tree), 3, { "data/weights": 50, "data/checkpoint": 50 });
    expect(s.hex(at("data/weights", 3))).not.toBe(s.hex(at("data/checkpoint", 3)));
  });
});

describe("one class alone", () => {
  it("has eight hues, the others are grey, and the hues stay", () => {
    const book = new ShadeBook(tree);
    const code = tree.index("code", 1);
    const sizes = { "code/rust": 50, "code/python": 40, "code/typescript": 30, "video/mp4": 500 };
    const s = run(book, 3, sizes, code);
    const hues = ["code/rust", "code/python", "code/typescript"].map((k) => s.hex(at(k, 3)));
    expect(new Set(hues).size).toBe(3);
    expect(toLch(rgba(s.hex(at("video/mp4", 3))))[1]).toBeLessThan(0.04);
    expect(s.own.has(at("video/mp4", 3))).toBe(false);
    const later = run(book, 3, { "code/typescript": 90, "code/go": 60, "code/python": 5 }, code);
    expect(later.hex(at("code/typescript", 3))).toBe(hues[2]);
    expect(later.hex(at("code/python", 3))).toBe(hues[1]);
    expect(hues.slice(1)).not.toContain(later.hex(at("code/go", 3)));
  });
});
