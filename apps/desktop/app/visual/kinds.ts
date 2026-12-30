// What each drawn row is in the class tree (lib/classTree.ts), and the colour it has at the class
// level on the screen (lib/classShades.ts). A frame carries its colours (`VisualFrame.shades`): every
// painter that asks treemap/paint.ts for a row's fill gets them, whatever draws it.

import { type ClassTree, NONE } from "@/lib/classTree";
import { FOLD_SHARE, hexOfRgb, type ShadeBook, shade, type Shades, tintOf } from "@/lib/classShades";
import { palette } from "@/lib/theme";
import { type RGBA, rgba } from "@/treemap/paint";

import { Kind } from "./frame";
import { type OneHue, oneHue } from "./oneHue";
import type { RowKinds, VisualFrame } from "./types";

export interface Mixed {
  bytes: number;
  folded: boolean;
}

/** A frame's colours at a class level. */
export interface RowShades extends Shades {
  readonly tree: ClassTree;
  /** 1 the classes alone (only 「一类一色」 has colours for them), 2 groups, 3 kinds */
  readonly level: 1 | 2 | 3;
  /** the class alone looked at, NONE without */
  readonly only: number;
  /** bytes drawn per group or kind */
  readonly weights: ReadonlyMap<number, number>;
  /** what is nearly all of one class, but of no one group or kind in it: per class the bytes drawn,
   * and whether folded folders are among it */
  readonly mixed: ReadonlyMap<number, Mixed>;
  /** a class's five hues, by its node */
  family(top: number): readonly string[];
  /** what the row's colour stands for: a kind, a group, or the class alone of what is mixed in it;
   * NONE: of nothing there is enough */
  node(row: number): number;
  /** the fill of a file or of small files, of a folded folder nearly all of one kind or class over the
   * grey it would have (`ground`); null: as without class levels */
  fill(row: number, ground: RGBA): RGBA | null;
  /** what a folded folder of a class is drawn in */
  fold(top: number): string;
  /** 「一类一色」: an open folder's ground, and what is in it, go with its class */
  readonly one: Pick<OneHue, "ground" | "uniform"> | null;
}

export interface ShadeOptions {
  tree: ClassTree;
  book: ShadeBook;
  level: 1 | 2 | 3;
  only: number;
  family: (top: number) => readonly string[];
  /** 「一类一色」: a class's five colours for folded folders */
  folds?: (top: number) => readonly string[];
}

/** The class a folded folder is nearly all of (its place in the class list), -1: of none. At 「粗」 its
 * tint is that class's. */
export function foldedClass(f: Pick<VisualFrame, "kind"> & Partial<Pick<VisualFrame, "kinds">>, i: number): number {
  return f.kinds && f.kind[i] === Kind.COLLAPSED && f.kinds.topShare[i]! >= 100 * FOLD_SHARE ? f.kinds.top[i]! : -1;
}

/** 「N 个小项」 take the colour of what is half of them or more, like at 「粗」. */
const HALF = 0.5;

/** What stands for a row at a level: its kind where that takes enough of it, else its group, else its
 * class (a game's folder of videos, sound and packs is a game's), else none. */
function nodeOf(f: VisualFrame, k: RowKinds, tree: ClassTree, level: 1 | 2 | 3, i: number): number {
  const kind = f.kind[i]!;
  const least = kind === Kind.FILE ? 0 : kind === Kind.SMALL ? HALF : kind === Kind.COLLAPSED ? FOLD_SHARE : 2;
  if (level === 3 && k.detailShare[i]! >= 100 * least) {
    const n = tree.node(3, k.detail[i]!);
    if (n !== NONE) return n;
  }
  if (level > 1 && k.midShare[i]! >= 100 * least) return tree.node(2, k.mid[i]!);
  return k.topShare[i]! >= 100 * least ? tree.node(1, k.top[i]!) : NONE;
}

export function shadeRows(f: VisualFrame, kinds: RowKinds, o: ShadeOptions): RowShades {
  const at = new Int16Array(f.count).fill(NONE);
  const weights = new Map<number, number>();
  const mixed = new Map<number, Mixed>();
  for (let i = 0; i < f.count; i++) {
    const n = nodeOf(f, kinds, o.tree, o.level, i);
    if (n === NONE) continue;
    at[i] = n;
    const bytes = Number(f.size[i]);
    if (o.tree.at(n)!.level > 1) weights.set(n, (weights.get(n) ?? 0) + bytes);
    else {
      const had = mixed.get(n);
      mixed.set(n, { bytes: (had?.bytes ?? 0) + bytes, folded: !!had?.folded || f.kind[i] === Kind.COLLAPSED });
    }
  }
  // (what is mixed takes none of the twelve: nothing else in the picture changes its colour for it)
  const shades = shade({ ...o, weights });
  const one = o.folds && o.only === NONE ? oneHue(f, kinds, { tree: o.tree, at, hex: shades.hex, family: o.family, folds: o.folds }) : null;
  return {
    ...shades,
    tree: o.tree,
    level: o.level,
    only: o.only,
    weights,
    mixed,
    family: o.family,
    node: (i) => (i >= 0 && i < f.count ? at[i]! : NONE),
    fold: (top) => (one ? o.folds!(top)[0]! : tintOf(palette().treemap.collapsed, shades.hex(top))),
    one,
    fill(i, ground) {
      if (one) return one.fill(i, ground);
      if (!(i < f.count) || at[i] === NONE) return null;
      const hex = shades.hex(at[i]!);
      return rgba(f.kind[i] === Kind.COLLAPSED ? tintOf(hexOfRgb(ground), hex) : hex);
    },
  };
}
