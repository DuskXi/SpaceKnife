// The fills of 「一类一色」 (appearance.class_colors, UI-VZ-39). What makes a picture restless is not how
// many colours it has but how often the hue changes from one block to the next, and the more levels are
// drawn, the smaller the blocks are. So:
//
// - A class is one hue; its groups and kinds are lightnesses of it (lib/classShades.ts sameHue).
// - A folded folder has a colour made for it (foldsOf), not the files' mixed into the grey.
// - A folder that is nearly all of one class has some of its colour as its ground, and a small folded
//   folder in it goes with it. Among others a small one is grey: only what is large stands out.
// - A small file has its class's colour, not its kind's, and a smaller one steps back.
//
// Opened or folded, more levels or fewer: the same part of the picture keeps its colour.

import { FOLD_SHARE, hexOfRgb, mixHex, readable } from "@/lib/classShades";
import { type ClassTree, NONE } from "@/lib/classTree";
import { themeName } from "@/lib/theme";
import { type RGBA, rgba } from "@/treemap/paint";

import { isPolarFrame, Kind } from "./frame";
import type { RowKinds, VisualFrame } from "./types";

export interface OneHueInput {
  tree: ClassTree;
  /** what stands for each row at the class level (kinds.ts), NONE: nothing */
  at: Int16Array;
  hex(node: number): string;
  /** a class's five hues for files, and for folded folders, by its node */
  family(top: number): readonly string[];
  folds(top: number): readonly string[];
}

export interface OneHue {
  /** a row's fill over the grey a folder has there; null: that grey, or 「其他」 for small items of none */
  fill(row: number, ground: RGBA): RGBA | null;
  /** an open folder's own ground or header, `c` where it is of no one class; `k`: how much of it */
  ground(row: number, c: RGBA, k?: number): RGBA;
  /** the class an open folder is nearly all of, NONE without: what is in it belongs together */
  uniform(row: number): number;
}

/** From how many CSS px² on a file has its kind's own colour (`own`) and is not mixed with the ground
 * (`back`), and a folded folder has its colour (`fold`) or, among others, half of it (`grey`). A bar
 * and a sector are long and thin: they look as large at less. */
interface Sizes {
  own: number;
  back: number;
  fold: number;
  grey: number;
}
export const BLOCK: Sizes = { own: 2600, back: 800, fold: 5000, grey: 2200 };
export const BAR: Sizes = { own: 1000, back: 320, fold: 1500, grey: 600 };

/** What a block's colour can be: a file's, that stepping back; a folded folder's, half of it among
 * others, and what goes with its own around it (`more`: 「+N 项」, a little less). */
const HOW = ["file", "faded", "fold", "half", "among", "more"] as const;
type How = (typeof HOW)[number];

/** How much of a class's colour a small folded folder among its own has, and a folder's ground. */
const calm = () => (themeName() === "dark" ? 0.55 : 0.6);
const tinge = () => (themeName() === "dark" ? 0.22 : 0.3);

/** CSS px² of a row. */
function areaOf(f: VisualFrame): (row: number) => number {
  const px = f.info.dpr * f.info.dpr;
  if (isPolarFrame(f)) {
    const turn = Math.PI / (((f.info.geometry as { unit?: number } | null)?.unit ?? 1) * px);
    return (i) => (f.a1[i]! - f.a0[i]!) * turn * (f.r1[i]! ** 2 - f.r0[i]! ** 2);
  }
  const { w, h } = f.geometry as { w?: Int32Array; h?: Int32Array };
  return w && h ? (i) => (w[i]! * h[i]!) / px : () => Infinity;
}

/** The class each open folder is nearly all of, from what is drawn in it. A folder comes before what
 * is in it, so from the last row on each has all of its own when its turn comes. */
function uniformOf(f: VisualFrame, k: RowKinds, tree: ClassTree): Int16Array {
  const out = new Int16Array(f.count).fill(NONE);
  const place = new Int32Array(f.count).fill(-1);
  let folders = 0;
  for (let i = 0; i < f.count; i++) if (f.kind[i] === Kind.FOLDER) place[i] = folders++;
  // the last one is for what is of none
  const wide = tree.nodes.reduce((n, x) => n + Number(x.level === 1), 0) + 1;
  const bytes = new Float64Array(folders * wide);
  for (let i = f.count - 1; i >= 0; i--) {
    const kind = f.kind[i]!;
    const up = f.parent[i]! >= 0 ? place[f.parent[i]!]! : -1;
    if (kind === Kind.FOLDER) {
      const mine = place[i]! * wide;
      let [all, best] = [0, 0];
      for (let t = 0; t < wide; t++) {
        const b = bytes[mine + t]!;
        all += b;
        if (b > bytes[mine + best]!) best = t;
        if (up >= 0) bytes[up * wide + t] = bytes[up * wide + t]! + b;
      }
      if (best < wide - 1 && all > 0 && bytes[mine + best]! >= FOLD_SHARE * all) out[i] = tree.node(1, best);
    } else if (up >= 0 && kind !== Kind.FREE && kind !== Kind.UNKNOWN) {
      const of = kind !== Kind.PENDING && k.topShare[i]! >= 100 * (kind === Kind.SMALL ? 0.5 : FOLD_SHARE) ? Math.min(k.top[i]!, wide - 1) : wide - 1;
      bytes[up * wide + of] = bytes[up * wide + of]! + Number(f.size[i]);
    }
  }
  return out;
}

export function oneHue(f: VisualFrame, k: RowKinds, o: OneHueInput): OneHue {
  const { tree, at } = o;
  const area = areaOf(f);
  const size = f.layout === "drawlist.v1" ? BLOCK : BAR;
  const uniform = uniformOf(f, k, tree);
  const [quiet, tint] = [calm(), tinge()];
  const isOther = (top: number) => tree.at(top)!.id === "other";
  const around = (i: number) => (f.parent[i]! >= 0 ? uniform[f.parent[i]!]! : NONE);
  /** of each node its class, and which of the class's five colours it has */
  const topOf = tree.nodes.map((_, n) => tree.up(n, 1));
  const slots = new Int8Array(tree.nodes.length).fill(-1);
  const slotOf = (n: number) => (slots[n]! >= 0 ? slots[n]! : (slots[n] = Math.max(0, o.family(topOf[n]!).indexOf(o.hex(n)))));

  const mix = (a: string, b: string, t: number) => readable(mixHex(a, b, t));
  type Make = (family: readonly string[], folds: readonly string[], slot: number, grey: string) => string;
  const make: Readonly<Record<How, Make>> = {
    file: (family, _, slot) => family[slot]!,
    faded: (family, folds) => mix(family[0]!, folds[0]!, 0.5),
    fold: (_, folds, slot) => folds[slot]!,
    half: (_, folds, slot, grey) => mix(grey, folds[slot]!, 0.5),
    among: (_, folds, _slot, grey) => mix(grey, folds[0]!, quiet),
    more: (_, folds, _slot, grey) => mix(grey, folds[0]!, quiet * 0.55),
  };
  // thousands of blocks, a few dozen colours: each is worked out once per grey (a new picture comes
  // several times a second while a scan runs)
  const made = new Map<RGBA, Map<number, RGBA>>();
  function colour(how: How, top: number, slot: number, ground: RGBA): RGBA {
    let of = made.get(ground);
    if (!of) made.set(ground, (of = new Map()));
    const key = (top * 8 + slot) * HOW.length + HOW.indexOf(how);
    let c = of.get(key);
    if (!c) of.set(key, (c = rgba(make[how](o.family(top), o.folds(top), slot, hexOfRgb(ground)))));
    return c;
  }
  function work(i: number, ground: RGBA): RGBA | null {
    const kind = f.kind[i]!;
    if (kind === Kind.MORE) {
      const up = around(i);
      return up === NONE || isOther(up) ? null : colour("more", up, 0, ground);
    }
    const n = at[i]!;
    if (n === NONE) return null;
    const px = area(i);
    const top = topOf[n]!;
    const slot = px < size.own ? 0 : slotOf(n);
    if (kind !== Kind.COLLAPSED) return px < size.back ? colour("faded", top, 0, ground) : colour("file", top, slot, ground);
    if (isOther(top)) return null;
    if (px >= size.fold) return colour("fold", top, slot, ground);
    if (around(i) === top) return colour("among", top, 0, ground);
    return px < size.grey ? null : colour("half", top, slot, ground);
  }

  return {
    uniform: (i) => uniform[i] ?? NONE,
    fill: (i, ground) => (i >= 0 && i < f.count ? work(i, ground) : null),
    ground(i, c, part = 1) {
      const top = uniform[i] ?? NONE;
      if (top === NONE || isOther(top)) return c;
      const own = rgba(o.folds(top)[0]!);
      const t = tint * part;
      return [0, 1, 2].map((x) => c[x]! + (own[x]! - c[x]!) * t).concat(c[3]) as unknown as RGBA;
    },
  };
}
