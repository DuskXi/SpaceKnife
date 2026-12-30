// What each choice of 「类别的配色」 (appearance.class_colors, UI-VZ-39) keeps to: every colour can be
// read on, a class is one hue, and the classes are told apart, by colour-blind people too. The numbers
// are the ones the scheme was made for; the first scheme falls short of them (the last test), so a
// change back to its way of colouring fails here.

import { afterEach, describe, expect, it } from "vitest";

import type { ThemeName } from "@design/tokens";

import { apart, familyOf, foldsOf, hexOfRgb, labelContrast, QUIET, tintOf } from "@/lib/classShades";
import { applyClassScheme, applyTheme, CLASS_SCHEMES, type ClassScheme, classScheme, palette } from "@/lib/theme";
import { type RGBA, rgba } from "@/treemap/paint";
import { inkColors, onGround } from "@/visual/known";
import { toLch } from "@/visual/oklch";

const CLASSES = ["video", "image", "audio", "archive", "exec", "doc", "game", "code", "data", "other"];
/** Those that take most of a drive; there is seldom much of the other two. */
const COMMON = CLASSES.filter((c) => c !== "audio" && c !== "doc");
const MINE = ["#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#808080", "#101010", "#F8F8F8", "#C71585"];

const base = (id: string) => (palette().treemap.class as Record<string, string>)[id]!;
const collapsed = () => palette().treemap.collapsed;
const folds = () => Object.fromEntries(CLASSES.map((id) => [id, id === "other" ? collapsed() : foldsOf(id, base(id), false)[0]!]));

/** How the two common kinds of colour blindness see a colour (Machado and others, 2009, complete). */
const SEEN: Record<string, readonly (readonly [number, number, number])[]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};
function seenBy(kind: string, hex: string): string {
  const m = SEEN[kind];
  if (!m) return hex;
  const [r, g, b] = rgba(hex).slice(0, 3).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  const to = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  return hexOfRgb([...m.map(([x, y, z]) => to(Math.min(1, Math.max(0, x * r + y * g + z * b)))), 1] as unknown as RGBA);
}
/** The two that are nearest to each other, and how near. */
function nearest(colors: Record<string, string>, of: readonly string[], kind = ""): { far: number; pair: string } {
  let best = { far: Infinity, pair: "" };
  of.forEach((a, i) => {
    for (const b of of.slice(i + 1)) {
      const far = apart(seenBy(kind, colors[a]!), seenBy(kind, colors[b]!));
      if (far < best.far) best = { far, pair: `${a} ${b}` };
    }
  });
  return best;
}

afterEach(() => {
  applyTheme("dark");
  applyClassScheme("several");
});

it("takes the first scheme for what it doesn't know", () => {
  expect(applyClassScheme("single")).toBe(true);
  expect(applyClassScheme("single")).toBe(false);
  for (const bad of ["", "SINGLE", 3, null, undefined]) {
    applyClassScheme("single");
    expect(applyClassScheme(bad)).toBe(true);
    expect(classScheme()).toBe(CLASS_SCHEMES[0]);
  }
});

const SINGLE = CLASS_SCHEMES.filter((s) => s !== "several");
describe.each(["dark", "light"] as ThemeName[])("%s", (theme) => {
  describe.each(SINGLE)("%s", (scheme: ClassScheme) => {
    const use = () => {
      applyTheme(theme);
      applyClassScheme(scheme);
    };

    it("can be read on everywhere, on the user's own colours' too", () => {
      use();
      for (const id of CLASSES) for (const hex of [...familyOf(id, base(id), false), ...foldsOf(id, base(id), false)]) expect(labelContrast(hex), `${id} ${hex}`).toBeGreaterThanOrEqual(4.5);
      for (const mine of MINE) for (const hex of [...familyOf("code", mine, true).slice(1), ...foldsOf("code", mine, true)]) expect(labelContrast(hex), `${mine} ${hex}`).toBeGreaterThanOrEqual(4.5);
    });

    it("has one hue to a class, for its files and its folded folders", () => {
      use();
      for (const id of CLASSES.filter((c) => c !== "other")) {
        const [, , h] = toLch(rgba(base(id)));
        for (const hex of [...familyOf(id, base(id), false), ...foldsOf(id, base(id), false)]) {
          const turn = Math.abs(Math.atan2(Math.sin(toLch(rgba(hex))[2] - h), Math.cos(toLch(rgba(hex))[2] - h))) * (180 / Math.PI);
          expect(turn, `${id} ${hex}`).toBeLessThan(18);
        }
      }
    });

    it("tells the groups of a class apart by lightness", () => {
      use();
      for (const id of CLASSES.filter((c) => c !== "other")) {
        const family = familyOf(id, base(id), false);
        family.forEach((a, i) => family.slice(i + 1).forEach((b) => expect(apart(a, b), `${id} ${a} ${b}`).toBeGreaterThan(0.045)));
      }
    });

    it("tells the classes apart where they are folded, to the colour-blind too", () => {
      use();
      const f = folds();
      expect(nearest(f, COMMON).far, nearest(f, COMMON).pair).toBeGreaterThan(0.09);
      expect(nearest(f, CLASSES).far, nearest(f, CLASSES).pair).toBeGreaterThan(0.07);
      for (const kind of ["protan", "deutan"]) {
        expect(nearest(f, COMMON, kind).far, `${kind} ${nearest(f, COMMON, kind).pair}`).toBeGreaterThan(0.065);
        expect(nearest(f, CLASSES, kind).far, `${kind} ${nearest(f, CLASSES, kind).pair}`).toBeGreaterThan(0.04);
      }
    });

    it("steps back from the files: deeper on dark, paler on light", () => {
      use();
      for (const id of CLASSES.filter((c) => c !== "other")) {
        const [file, fold] = [toLch(rgba(base(id))), toLch(rgba(foldsOf(id, base(id), false)[0]!))];
        // (teal programs on light: as light, but duller)
        if (theme === "dark") expect(fold[0], id).toBeLessThan(file[0]);
        else expect(fold[0] > file[0] || fold[1] < file[1], id).toBe(true);
      }
    });

    it("leaves the names on a tinged header readable", () => {
      use();
      const levels = Object.values(palette().treemap.level as unknown as Record<string, { headerBg: string; headerText: string; headerSub: string }>).filter((l) => l.headerBg);
      expect(levels).toHaveLength(4);
      for (const l of levels)
        for (const id of CLASSES.filter((c) => c !== "other")) {
          const [c, own, t] = [rgba(l.headerBg), rgba(foldsOf(id, base(id), false)[0]!), 0.8 * (theme === "dark" ? 0.22 : 0.3)];
          const ground = [0, 1, 2].map((i) => c[i]! + (own[i]! - c[i]!) * t).concat(1) as unknown as RGBA;
          for (const ink of [l.headerText, l.headerSub, inkColors()[0]]) expect(onGround(ink, ground), `${ink} on ${id}'s ${hexOfRgb(ground)}`).toBeGreaterThanOrEqual(4.5);
        }
    });
  });

  if (theme === "dark") it.each(SINGLE)("%s: no class glares, however large its blocks", (scheme) => {
    applyTheme("dark");
    applyClassScheme(scheme);
    const pure = (hex: string) => toLch(rgba(hex))[1] / toLch(rgba(hex))[0];
    for (const id of CLASSES.filter((c) => c !== "other")) {
      for (const hex of foldsOf(id, base(id), false)) expect(pure(hex), `${id} ${hex}`).toBeLessThan(QUIET + 0.005);
      expect(pure(base(id)), `${id} ${base(id)}`).toBeLessThan(0.28);
    }
    // (a colour of the user is moved a little further where its text needs it)
    for (const mine of MINE) for (const hex of foldsOf("code", mine, true)) expect(pure(hex), `${mine} ${hex}`).toBeLessThan(QUIET + 0.02);
    // the red is as strong as the blue and the green beside it, and still none of the other reds
    const [red, fold] = [base("game"), foldsOf("game", base("game"), false)[0]!];
    expect(toLch(rgba(red))[1]).toBeLessThan(toLch(rgba(base("image")))[1]);
    expect(toLch(rgba(fold))[1]).toBeLessThan(toLch(rgba(foldsOf("image", base("image"), false)[0]!))[1]);
    for (const kind of ["", "protan", "deutan"])
      for (const [name, other] of [["orange", base("video")], ["mauve", base("audio")], ["danger", palette().color.status.danger]] as const)
        expect(apart(seenBy(kind, red), seenBy(kind, other)), `${kind} ${name}`).toBeGreaterThan(0.1);
    // what it was
    expect(pure("#741008")).toBeGreaterThan(QUIET + 0.05);
    expect(pure("#BE1022")).toBeGreaterThan(0.38);
  });

  it("changes two files' colours on dark for that, and none on light", () => {
    applyTheme(theme);
    applyClassScheme("several");
    const before = CLASSES.map(base);
    applyClassScheme("single");
    expect(CLASSES.filter((id, i) => base(id) !== before[i])).toEqual(theme === "dark" ? ["doc", "game"] : []);
  });

  it("moves two classes only where the programs are teal, away from each other", () => {
    applyTheme(theme);
    applyClassScheme("single");
    const [plain, plainFolds] = [Object.fromEntries(CLASSES.map((id) => [id, base(id)])), folds()];
    applyClassScheme("single_teal");
    const [teal, tealFolds] = [Object.fromEntries(CLASSES.map((id) => [id, base(id)])), folds()];
    expect(CLASSES.filter((id) => plain[id] !== teal[id])).toEqual(["exec", "data"]);
    expect(CLASSES.filter((id) => plainFolds[id] !== tealFolds[id]).every((id) => id === "exec" || id === "data")).toBe(true);
    const turn = (c: Record<string, string>) => Math.abs(toLch(rgba(c.exec!))[2] - toLch(rgba(c.data!))[2]) * (180 / Math.PI);
    expect(turn(plain)).toBeLessThan(12);
    expect(turn(teal)).toBeGreaterThan(25);
    expect(apart(teal.exec!, teal.data!)).toBeGreaterThan(apart(plain.exec!, plain.data!));
  });

  it("is told apart better than the files' colours mixed into the grey", () => {
    applyTheme(theme);
    const old = Object.fromEntries(CLASSES.map((id) => [id, id === "other" ? collapsed() : tintOf(collapsed(), base(id))]));
    applyClassScheme("single");
    for (const kind of ["", "protan", "deutan"]) expect(nearest(folds(), COMMON, kind).far, kind).toBeGreaterThan(1.3 * nearest(old, COMMON, kind).far);
    // what the thresholds above would say of it
    expect(nearest(old, COMMON).far).toBeLessThan(0.07);
    expect(nearest(old, COMMON, "protan").far).toBeLessThan(0.05);
  });
});
