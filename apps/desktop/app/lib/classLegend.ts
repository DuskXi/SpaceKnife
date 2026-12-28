// The legend of the class levels (UI-VZ-35): which groups or kinds are in the picture, a class to a
// line, and which of them have a colour that stands for them alone.

import type { ClassNode } from "./classTree";
import type { RowShades } from "@/visual/kinds";

export interface LegendItem {
  node: number;
  /** ClassNode.id, for what is asked of the backend about it (`:class:code/rust`) */
  id: string;
  level: ClassNode["level"];
  name: string;
  color: string;
  bytes: number;
  /** the colour stands for it; else it only shares its class's or another's */
  own: boolean;
}
export interface LegendClass extends LegendItem {
  items: LegendItem[];
}

/** The classes in a picture with what is in each, the largest first; the ones without a colour of
 * their own after the ones with. */
export function legendOf(s: RowShades): LegendClass[] {
  const { tree } = s;
  const item = (node: number, bytes: number): LegendItem => {
    const n = tree.at(node)!;
    return { node, id: n.id, level: n.level, name: n.name, color: s.hex(node), bytes, own: s.own.has(node) };
  };
  const tops = new Map<number, LegendClass>();
  for (const [node, bytes] of s.weights) {
    const top = tree.up(node, 1);
    let c = tops.get(top);
    if (!c) tops.set(top, (c = { ...item(top, 0), color: s.family(top)[0]!, own: true, items: [] }));
    c.bytes += bytes;
    c.items.push(item(node, bytes));
  }
  const large = (a: LegendItem, b: LegendItem) => b.bytes - a.bytes || a.node - b.node;
  const out = [...tops.values()].sort((a, b) => Number(b.node === s.only) - Number(a.node === s.only) || large(a, b));
  for (const c of out) c.items.sort((a, b) => Number(b.own) - Number(a.own) || large(a, b));
  return out;
}
