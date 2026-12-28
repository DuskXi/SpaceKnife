// The class tree (docs/class-tree-and-places.md): the file classes, the groups in each and the kinds
// in those, down to a language or a format. A file is of one kind, a kind in one group, a group in
// one class: every level adds up to the one above it, so moving 「类别粗细」 changes no total.
//
// The backend sends one list per level (classes.tree) and numbers what it speaks of by the places in
// them, which belong to the tree's `version`. Here the three are one list of nodes; NONE is no node.

import type { ClassTree as WireTree } from "@/protocol/generated";

/** How finely the picture's colours, the legend and the totals tell files apart (UI-VZ-35). */
export type ClassLevel = "coarse" | "medium" | "fine";
export const CLASS_LEVELS = ["coarse", "medium", "fine"] as const satisfies readonly ClassLevel[];
export type LevelNo = 1 | 2 | 3;
export const levelNo = (l: ClassLevel): LevelNo => (CLASS_LEVELS.indexOf(l) + 1) as LevelNo;

export const NONE = -1;
/** A row of a frame that is in no class (the columns `top`, `mid`, `detail`). */
const NO_KIND = 255;

export interface ClassNode {
  /** `code`, `code/build`, `code/rust`: what `:class:` takes. Its own among its level's; a group of
   * one kind has the same as that. */
  id: string;
  /** in the interface language */
  name: string;
  /** 1 a class, 2 a group, 3 a kind */
  level: LevelNo;
  /** the node it is in, NONE for a class */
  parent: number;
}

export class ClassTree {
  readonly nodes: readonly ClassNode[];
  readonly version: number;
  private readonly first: readonly [number, number, number, number];
  private readonly byId: readonly Map<string, number>[];
  private readonly kids: readonly number[][];

  constructor(w: WireTree) {
    this.version = w.version;
    const [t, m, d] = [w.tops.length, w.mids.length, w.details.length];
    this.first = [0, t, t + m, t + m + d];
    this.nodes = [
      ...w.tops.map((n): ClassNode => ({ id: n.id, name: n.name, level: 1, parent: NONE })),
      ...w.mids.map((n): ClassNode => ({ id: n.id, name: n.name, level: 2, parent: n.up })),
      ...w.details.map((n): ClassNode => ({ id: n.id, name: n.name, level: 3, parent: t + n.up })),
    ];
    this.byId = [new Map(), new Map(), new Map()];
    this.kids = this.nodes.map(() => []);
    this.nodes.forEach((n, i) => {
      this.byId[n.level - 1]!.set(n.id, i);
      if (n.parent >= 0) this.kids[n.parent]!.push(i);
    });
  }

  at = (i: number): ClassNode | undefined => this.nodes[i];
  /** The node of a level by its id. */
  index = (id: string, level: LevelNo): number => this.byId[level - 1]!.get(id) ?? NONE;
  /** The node a frame's or a summary's number stands for. */
  node(level: LevelNo, no: number): number {
    const i = this.first[level - 1]! + no;
    return no === NO_KIND || i >= this.first[level]! ? NONE : i;
  }
  children = (i: number): readonly number[] => this.kids[i] ?? [];

  /** The node of `level` that `i` lies in (itself at its own level); NONE when `i` is above it. */
  up(i: number, level: LevelNo): number {
    let at = i;
    while (at >= 0 && this.nodes[at]!.level > level) at = this.nodes[at]!.parent;
    return at >= 0 && this.nodes[at]!.level === level ? at : NONE;
  }

  /** What the hover card says a file is: 「代码/开发 · Rust」, the group left out. */
  say(i: number): string {
    const n = this.nodes[i];
    if (!n) return "";
    const top = this.nodes[this.up(i, 1)]!;
    return n.level === 1 || n.name === top.name ? top.name : `${top.name} · ${n.name}`;
  }
}

// ------------------------------------------------------------------ totals

/** How much is in a node, and in the nodes in it, the largest first. */
export interface AmountNode {
  node: number;
  files: number;
  bytes: number;
  kids: AmountNode[];
}

type Stat = { index: number; files: number; bytes: number };

/** The totals of a summary (tree.summary `levels`) as a tree. */
export function amountsOf(tree: ClassTree, levels: { tops: readonly Stat[]; mids: readonly Stat[]; details: readonly Stat[] }): AmountNode[] {
  const made = new Map<number, AmountNode>();
  const out: AmountNode[] = [];
  for (const [level, list] of [levels.tops, levels.mids, levels.details].entries())
    for (const s of list) {
      const node = tree.node((level + 1) as LevelNo, s.index);
      if (node === NONE) continue;
      const a: AmountNode = { node, files: s.files, bytes: s.bytes, kids: [] };
      made.set(node, a);
      (level === 0 ? out : made.get(tree.nodes[node]!.parent)?.kids)?.push(a);
    }
  const order = (list: AmountNode[]) => list.sort((a, b) => b.bytes - a.bytes || a.node - b.node).forEach((n) => order(n.kids));
  order(out);
  return out;
}
