// The colours of the class levels (UI-VZ-35). Every class is a family of five hues: its own colour
// (slot 0) and four of the same family, told apart by lightness and warmth. A group has a slot of its
// own for good; which groups and kinds are *given* theirs depends on how much of a picture they take:
// at most BUDGET colours at once, the larger first, the others stay in the colour of what they are in.
//
// What was given a colour keeps it for the rest of the scan (ShadeBook): zooming in, other levels of
// detail and the other view of a split don't make a class change its colour. Another scan starts
// afresh.

import { type ClassScheme, classScheme, palette, paletteOf, themeName } from "@/lib/theme";
import { labelColors, type RGBA, rgba } from "@/treemap/paint";
import { fromLch, toLch } from "@/visual/oklch";

import type { ClassTree } from "./classTree";

/** Colours of their own in one picture. */
export const BUDGET = 12;
/** What takes less of the picture than this is not given a colour, and doesn't count as one: nobody
 * tells blocks that small apart by it. */
export const LEAST = 0.02;
/** The branch palette's hues, for 「只看这一类」: neighbours in this order are far apart. */
const ONLY_ORDER = [1, 2, 3, 4, 7, 8, 5, 6] as const;

/** The groups of each class, by the slot they have in its family; others take the free ones in the
 * tree's order. */
const HOME: Readonly<Record<string, readonly string[]>> = {
  video: ["film", "broadcast", "game-video", "", "rest"],
  image: ["picture", "raw", "design", "textures", "rest"],
  audio: ["sound", "scores", "", "", "rest"],
  archive: ["compressed", "vm", "image", "", "rest"],
  exec: ["program", "installer", "script", "records", "by-folder"],
  doc: ["office", "ebook", "text", "mail", "rest"],
  game: ["packs", "program", "media"],
  code: ["source", "build", "packages", "vcs", "in-project"],
  data: ["model", "scientific", "files", "database", "by-folder"],
  other: ["unrecognised", "resources", "config", "temp"],
};
/** The slot a group has for good; undefined: none of these. */
function homeOf(id: string): number | undefined {
  const at = id.indexOf("/");
  const slot = HOME[id.slice(0, at)]?.indexOf(id.slice(at + 1)) ?? -1;
  return slot < 0 ? undefined : slot;
}
/** Kinds that ask for another slot than their group's. */
const HOME_KIND: Readonly<Record<string, number>> = { "data/checkpoint": 1 };

// ------------------------------------------------------------------ colours

export const hexOfRgb = (c: RGBA): string => `#${c.slice(0, 3).map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("")}`.toUpperCase();

/** `a` with `t` of `b` in it. */
export function mixHex(a: string, b: string, t: number): string {
  const [p, q] = [rgba(a), rgba(b)];
  return hexOfRgb([0, 1, 2].map((i) => p[i]! + (q[i]! - p[i]!) * t).concat(1) as unknown as RGBA);
}

function luminance(hex: string): number {
  const [r, g, b] = rgba(hex).slice(0, 3).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Contrast of two opaque colours. */
export function contrastHex(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** The least contrast of a block's name and of its size, which is written a little fainter. */
export function labelContrast(bg: string): number {
  const [name, size] = labelColors(rgba(bg));
  const ink = name.slice(0, 7);
  return Math.min(contrastHex(ink, bg), contrastHex(mixHex(bg, ink, parseInt(size.slice(7) || "FF", 16) / 255), bg));
}
export const READABLE = 4.5;

const made = new Map<string, string>();
const once = (key: string, make: () => string): string => {
  let v = made.get(key);
  if (v === undefined) made.set(key, (v = make()));
  return v;
};

/** Lightnesses text can be read on, white or black. */
const STEPS = [0.41, 0.49, 0.67, 0.74, 0.82, 0.9];
/** The four other hues of a colour the user picked for a class: the lightnesses furthest from its
 * own, a little warmer and cooler by turns, the further ones fainter. */
function shadeOf(base: string, slot: number): string {
  return once(`${base} ${slot}`, () => {
    const [L, C, h] = toLch(rgba(base));
    const far = [...STEPS].sort((a, b) => Math.abs(a - L) - Math.abs(b - L)).slice(2);
    const to = far[slot - 1]!;
    const [dh, c] = [[-0.22, 0.95], [0.24, 0.85], [0.12, 0.7], [-0.4, 0.55]][slot - 1] as [number, number];
    for (let step = 0; ; step++) {
      const hex = hexOfRgb(fromLch([to + (to < 0.58 ? -0.012 : 0.012) * step, C * c, h + dh]));
      if (labelContrast(hex) >= READABLE || step > 10) return hex;
    }
  });
}

/** 「一类一色」: the four others are the same hue, darker or lighter by turns, the last one duller. */
function sameHue(base: string, slot: number): string {
  return once(`hue ${base} ${slot}`, () => {
    const [L, C, h] = toLch(rgba(base));
    const far = STEPS.filter((s) => Math.abs(s - L) >= 0.075).sort((a, b) => Math.abs(a - L) - Math.abs(b - L));
    const one = far[0]!;
    const two = far.find((s) => Math.sign(s - L) !== Math.sign(one - L)) ?? far[1]!;
    const three = far.find((s) => Math.abs(s - one) > 0.06 && Math.abs(s - two) > 0.06) ?? far[2]!;
    const to = slot === 4 ? L + (L > 0.6 ? -0.05 : 0.05) : [one, two, three][slot - 1]!;
    // (as strong as the class's own, a lighter one would glare)
    const c = slot === 4 ? 0.65 : to > L ? 0.78 : 0.92;
    return readable(hexOfRgb(fromLch([to, C * c, h])));
  });
}

/** A class's five hues; `own`: the colour the user gave it in this theme (null: the theme's). */
export function familyOf(id: string, base: string, own: boolean, scheme: ClassScheme = classScheme()): readonly string[] {
  const shades = scheme === "several" && !own ? (paletteOf(scheme).treemap.classShade as unknown as Record<string, Record<string, string>>)[id] : undefined;
  return [0, 1, 2, 3, 4].map((i) => (i === 0 ? base : scheme !== "several" ? sameHue(base, i) : shades ? shades[String(i)]! : shadeOf(base, i)));
}

/** The colour, as much darker or lighter as a block's name and size need to be read on it. */
export function readable(hex: string): string {
  if (labelContrast(hex) >= READABLE) return hex;
  return once(`read ${hex}`, () => {
    const [L, C, h] = toLch(rgba(hex));
    for (let step = 1; step < 60; step++)
      for (const way of [-1, 1]) {
        const out = hexOfRgb(fromLch([L + way * 0.008 * step, C, h]));
        if (labelContrast(out) >= READABLE) return out;
      }
    return hex;
  });
}

/** On dark, how strong a folded folder's colour may be for its lightness (OKLCH chroma over it):
 * they are the largest blocks there are, and a pure red or indigo over a third of the picture
 * glares. The tokens keep to it, and what is made of the user's colours. */
export const QUIET = 0.31;

/** 「一类一色」: what a class's folded folders are drawn in, for each of its five hues. A colour made
 * for them (deeper than the files' on dark, paler on light: they step back from them), not the
 * files' mixed into the grey, which takes from every class what tells it from the others. */
export function foldsOf(id: string, base: string, own: boolean, scheme: ClassScheme = classScheme()): readonly string[] {
  const token = own ? undefined : (paletteOf(scheme).treemap.classFold as Record<string, string>)[id];
  const dark = themeName() === "dark";
  return [0, 1, 2, 3, 4].map((i) =>
    once(`fold ${dark} ${token ?? base} ${token ? "" : "own"} ${i}`, () => {
      let [L, C, h] = toLch(rgba(token ?? base));
      if (!token) {
        const t = Math.min(1, Math.max(0, (L - 0.42) / 0.46));
        [L, C] = dark ? [0.36 + 0.15 * t, C * 0.75] : [0.7 + 0.19 * t, C * 0.65];
      }
      // (a dark one has no room below it: deeper, it would go under the grey)
      const steps = !dark ? [0, -0.05, 0.03, -0.025, -0.02] : L < 0.32 ? [0, 0.045, 0.03, 0.06, 0.015] : [0, -0.05, 0.05, -0.025, 0.025];
      L += steps[i]!;
      C *= i === 4 ? 0.8 : 1;
      return readable(hexOfRgb(fromLch([L, dark ? Math.min(C, QUIET * L) : C, h])));
    }),
  );
}

/** How far apart two colours look (OKLab). */
export function apart(a: string, b: string): number {
  const [[l, c, h], [m, d, k]] = [toLch(rgba(a)), toLch(rgba(b))];
  return Math.hypot(l - m, c * Math.cos(h) - d * Math.cos(k), c * Math.sin(h) - d * Math.sin(k));
}
/** The least a tint has to differ from the grey it is on: a pale colour takes more of itself. */
const SEEN = 0.045;

/** A folded folder nearly all of one kind: the grey it is drawn in, with as much of the kind's
 * colour that it is told by it, and as its label can be read on. */
export function tintOf(ground: string, color: string): string {
  return once(`${ground}+${color}`, () => {
    let t = themeName() === "dark" ? 0.36 : 0.5;
    while (t < 0.8 && apart(mixHex(ground, color, t), ground) < SEEN) t += 0.04;
    let out = mixHex(ground, color, t);
    while (t > 0.1 && labelContrast(out) < READABLE) out = mixHex(ground, color, (t -= 0.02));
    return out;
  });
}
/** So much of a folded folder has to be of one kind, or one class, for it to take its colour. */
export const FOLD_SHARE = 0.8;

// ------------------------------------------------------------------ who gets which

/** What has been given a colour in a scan so far. */
export class ShadeBook {
  /** groups that have their slot's colour */
  readonly groups = new Set<number>();
  /** the slot each kind had last */
  readonly kinds = new Map<number, number>();
  /** 「只看这一类」: the hue each group or kind had last (its place in ONLY_ORDER) */
  readonly only = new Map<number, number>();
  constructor(readonly tree: ClassTree) {}
}

const slotsOf = new WeakMap<ClassTree, Int8Array>();
/** The slot of every group (and of a kind that asks for one); -1: none is left for it. */
export function homeSlots(tree: ClassTree): Int8Array {
  let out = slotsOf.get(tree);
  if (out) return out;
  out = new Int8Array(tree.nodes.length).fill(-1);
  tree.nodes.forEach((n, i) => {
    if (n.level === 3) out![i] = HOME_KIND[n.id] ?? -1;
    if (n.level !== 1) return;
    const groups = tree.children(i);
    const taken = new Set<number>();
    for (const g of groups) {
      const slot = homeOf(tree.nodes[g]!.id);
      if (slot !== undefined) taken.add((out![g] = slot));
    }
    for (const g of groups) {
      if (out![g]! >= 0) continue;
      const free = [0, 1, 2, 3, 4].find((s) => !taken.has(s));
      if (free !== undefined) taken.add((out![g] = free));
    }
  });
  slotsOf.set(tree, out);
  return out;
}

export interface Shades {
  /** the colour of a group or kind (or a class); of a kind not given one: what it is in */
  hex(node: number): string;
  /** the groups or kinds the colours stand for: the others only share one */
  readonly own: ReadonlySet<number>;
}

/** The colours of a picture for whatever stands beside it (state/classLevel.ts colorsOf). */
export interface PictureColors {
  /** the class tree the nodes are of; null: the backend has none */
  readonly tree: ClassTree | null;
  /** 「粗」, or another colour mode: the ten classes' own colours */
  readonly plain: boolean;
  /** of a class, a group or a kind */
  hex(node: number): string;
  /** of a class, by its id */
  top(id: string): string;
  /** a class's five hues, for what is in no class */
  hues(id: string): readonly string[];
}

export interface ShadeInput {
  tree: ClassTree;
  book: ShadeBook;
  /** 1 the classes alone, 2 groups, 3 kinds */
  level: 1 | 2 | 3;
  /** bytes drawn per group or kind (at 3 also per group, where no one kind takes most of a row) */
  weights: ReadonlyMap<number, number>;
  /** the class's family, by its node */
  family: (top: number) => readonly string[];
  /** the class alone looked at (its node), NONE: all */
  only: number;
}

/** Gives the picture's groups or kinds their colours. What the book already has stays as it is. */
export function shade(o: ShadeInput): Shades {
  if (o.only >= 0) return shadeOnly(o);
  if (o.level === 1) return { hex: (n) => o.family(o.tree.up(n, 1))[0]!, own: new Set(o.tree.nodes.flatMap((n, i) => (n.level === 1 ? [i] : []))) };
  return o.level === 2 ? shadeGroups(o) : shadeKinds(o);
}

const bySize = (w: ReadonlyMap<number, number>) => [...w].sort((a, b) => b[1] - a[1] || a[0] - b[0]);

/** How many colours take a real part of the picture: that many are BUDGET at most. */
export function counted(weights: ReadonlyMap<number, number>, all: number, hex: (n: number) => string): number {
  const share = new Map<string, number>();
  for (const [n, b] of weights) share.set(hex(n), (share.get(hex(n)) ?? 0) + b);
  return [...share.values()].filter((b) => b >= LEAST * all).length;
}
export const total = (w: ReadonlyMap<number, number>) => [...w.values()].reduce((a, b) => a + b, 0);

/** The nodes whose colour is theirs, not shared: the class's own colour is its first group's where
 * that is in the picture (「代码」's is what is written by hand), else the largest one's. */
function owners(o: ShadeInput, hex: (n: number) => string): Set<number> {
  const { tree, weights } = o;
  const home = homeSlots(tree);
  const best = new Map<string, number>();
  const main = (n: number) => home[tree.up(n, 2)] === 0;
  for (const [n] of bySize(weights)) {
    const key = `${tree.up(n, 1)} ${hex(n)}`;
    const had = best.get(key);
    if (had === undefined || (!main(had) && main(n) && hex(n) === o.family(tree.up(n, 1))[0])) best.set(key, n);
  }
  return new Set(best.values());
}

function shadeGroups(o: ShadeInput): Shades {
  const { tree, book, weights } = o;
  const home = homeSlots(tree);
  const all = total(weights);
  const hex = (n: number): string => {
    const g = tree.up(n, 2);
    const fam = o.family(tree.up(n, 1));
    return g >= 0 && book.groups.has(g) ? fam[Math.max(0, home[g]!)]! : fam[0]!;
  };
  for (const [g, b] of bySize(weights)) {
    if (b < LEAST * all || book.groups.has(g) || home[g]! <= 0) continue;
    book.groups.add(g);
    if (counted(weights, all, hex) > BUDGET) book.groups.delete(g);
  }
  return { hex, own: owners(o, hex) };
}

function shadeKinds(o: ShadeInput): Shades {
  const { tree, book, weights } = o;
  const home = homeSlots(tree);
  const all = total(weights);
  /** who has a slot in this picture: class → slot → kind */
  const held = new Map<number, Map<number, number>>();
  const mine = new Map<number, number>();
  const give = (k: number, slot: number) => {
    const top = tree.up(k, 1);
    held.set(top, (held.get(top) ?? new Map()).set(slot, k));
    mine.set(k, slot);
  };
  const take = (k: number) => {
    held.get(tree.up(k, 1))!.delete(mine.get(k)!);
    mine.delete(k);
  };
  const free = (k: number, slot: number) => !held.get(tree.up(k, 1))?.has(slot);
  const hex = (n: number): string => {
    const top = tree.up(n, 1);
    const fam = o.family(top);
    if (n < 0 || tree.nodes[n]!.level === 1) return fam[0]!;
    const own = mine.get(n);
    if (own !== undefined) return fam[own]!;
    // not in this picture, but in one before: it has the same colour beside this one too
    const was = weights.has(n) ? undefined : book.kinds.get(n);
    if (was !== undefined && free(n, was)) return fam[was]!;
    // of its group: the colour the group has at 「中」, unless that is another group's here
    const g = tree.up(n, 2);
    const slot = Math.max(0, home[g]!);
    const holder = held.get(top)?.get(slot);
    if (holder !== undefined ? tree.up(holder, 2) === g : slot > 0 && book.groups.has(g)) return fam[slot]!;
    const other = [...(held.get(top) ?? [])].find(([, k]) => tree.up(k, 2) === g);
    return fam[other ? other[0] : 0]!;
  };
  const list = bySize(weights);
  // what had a colour before has it again, the larger first
  for (const [k] of list) {
    const was = book.kinds.get(k);
    if (was !== undefined && free(k, was)) give(k, was);
  }
  for (const [k, b] of list) {
    if (mine.has(k) || b < LEAST * all) continue;
    const g = home[tree.up(k, 2)]!;
    const used = new Set([...book.kinds].filter(([x]) => tree.up(x, 1) === tree.up(k, 1)).map(([, s]) => s));
    // the one it asks for, its group's, then one nothing had yet, then any; the class's own colour
    // stands for everything without one, so only its first group's kinds take it
    const wish = [home[k]!, g, ...[3, 4, 2, 1].filter((s) => !used.has(s)), 3, 4, 2, 1].filter((s) => s > 0 || (s === 0 && g === 0));
    const slot = wish.find((s) => free(k, s));
    if (slot === undefined) continue;
    give(k, slot);
    if (slot > 0 && counted(weights, all, hex) > BUDGET) take(k);
    else book.kinds.set(k, slot);
  }
  return { hex, own: owners(o, hex) };
}

/** One class in the eight hues of the branches, the rest faded to grey. */
function shadeOnly(o: ShadeInput): Shades {
  const { tree, book, weights, only } = o;
  const V = palette().visual.branch as unknown as Record<string, Record<string, string>>;
  const grey = palette().treemap.collapsed;
  const inside = bySize(weights).filter(([n]) => tree.up(n, 1) === only);
  const mine = new Map<number, number>();
  const taken = new Set<number>();
  for (const [n] of inside) {
    const was = book.only.get(n);
    if (was !== undefined && !taken.has(was)) taken.add(was), mine.set(n, was);
  }
  for (const [n] of inside) {
    if (mine.has(n)) continue;
    const known = new Set(book.only.values());
    const all = ONLY_ORDER.map((_, i) => i).filter((i) => !taken.has(i));
    const slot = all.find((i) => !known.has(i)) ?? all[0];
    if (slot === undefined) break;
    taken.add(slot);
    mine.set(n, slot);
    book.only.set(n, slot);
  }
  const hex = (n: number): string => {
    const top = tree.up(n, 1);
    const base = o.family(top)[0]!;
    if (top !== only) return mixHex(grey, base, 0.1);
    const slot = mine.get(tree.up(n, o.level));
    return slot === undefined ? (n === only ? base : mixHex(base, grey, 0.45)) : V[String(ONLY_ORDER[slot])]!["2"]!;
  };
  return { hex, own: new Set(mine.keys()) };
}
