// What each drawn row is in the class tree (lib/classTree.ts), and the colour it has at the class
// level on the screen (lib/classShades.ts). A frame carries its colours (`VisualFrame.shades`): every
// painter that asks treemap/paint.ts for a row's fill gets them, whatever draws it.

import { type ClassTree, NONE } from "@/lib/classTree";
import { FOLD_SHARE, hexOfRgb, type ShadeBook, shade, type Shades, tintOf } from "@/lib/classShades";
import { type RGBA, rgba } from "@/treemap/paint";

import { Kind } from "./frame";
import type { RowKinds, VisualFrame } from "./types";

/** A frame's colours at a class level. */
export interface RowShades extends Shades {
  readonly tree: ClassTree;
  /** 2 groups, 3 kinds */
  readonly level: 2 | 3;
  /** the class alone looked at, NONE without */
  readonly only: number;
  /** bytes drawn per group or kind */
  readonly weights: ReadonlyMap<number, number>;
  /** a class's five hues, by its node */
  family(top: number): readonly string[];
  /** what the row's colour stands for, NONE when it is not one of these */
  node(row: number): number;
  /** the fill of a file or of small files, of a folded folder nearly all of one kind over the grey it
   * would have (`ground`); null: as without class levels */
  fill(row: number, ground: RGBA): RGBA | null;
}

export interface ShadeOptions {
  tree: ClassTree;
  book: ShadeBook;
  level: 2 | 3;
  only: number;
  family: (top: number) => readonly string[];
}

/** 「N 个小项」 take the colour of what is half of them or more, like at 「粗」. */
const HALF = 0.5;

/** What stands for a row at a level: its kind where that takes enough of it, else its group, else none. */
function nodeOf(f: VisualFrame, k: RowKinds, tree: ClassTree, level: 2 | 3, i: number): number {
  const kind = f.kind[i]!;
  const least = kind === Kind.FILE ? 0 : kind === Kind.SMALL ? HALF : kind === Kind.COLLAPSED ? FOLD_SHARE : 2;
  if (level === 3 && k.detailShare[i]! >= 100 * least) {
    const n = tree.node(3, k.detail[i]!);
    if (n !== NONE) return n;
  }
  return k.midShare[i]! >= 100 * least ? tree.node(2, k.mid[i]!) : NONE;
}

export function shadeRows(f: VisualFrame, kinds: RowKinds, o: ShadeOptions): RowShades {
  const at = new Int16Array(f.count).fill(NONE);
  const weights = new Map<number, number>();
  for (let i = 0; i < f.count; i++) {
    const n = nodeOf(f, kinds, o.tree, o.level, i);
    if (n === NONE) continue;
    at[i] = n;
    weights.set(n, (weights.get(n) ?? 0) + Number(f.size[i]));
  }
  const shades = shade({ ...o, weights });
  return {
    ...shades,
    tree: o.tree,
    level: o.level,
    only: o.only,
    weights,
    family: o.family,
    node: (i) => (i >= 0 && i < f.count ? at[i]! : NONE),
    fill(i, ground) {
      if (!(i < f.count) || at[i] === NONE) return null;
      const hex = shades.hex(at[i]!);
      return rgba(f.kind[i] === Kind.COLLAPSED ? tintOf(hexOfRgb(ground), hex) : hex);
    },
  };
}
