// Whether a folder is one that a tool made: by what lies next to it and in it (kinds.js), not by its
// name alone.

import { KINDS, SOURCE } from "./kinds.js";
import { nameOf, parentOf } from "./paths.js";

/** Whether a folder's items (by lower-case name) hold a name; `*` in it is any text. */
export function holds(items, name) {
  const n = name.toLowerCase();
  if (!n.includes("*")) return items.has(n);
  const [start, end] = n.split("*");
  return [...items.keys()].some((k) => k.length > start.length + end.length && k.startsWith(start) && k.endsWith(end));
}

const called = (kind, name) => kind.names.some((n) => n.toLowerCase() === name);

/** @param list gives what is directly in a folder: a Map by lower-case name
 *  → { kind, proof }: it is one, and why (`proof` {}: its name is enough)
 *  → { own }: it is a project itself, whose mark is `own` (a build made right in the sources)
 *  → null: nothing says so */
export async function recognise(path, list) {
  const name = nameOf(path).toLowerCase();
  const above = parentOf(path);
  const beside = above ? await list(above) : new Map();
  const proves = async (p) => (p.beside ?? []).every((n) => holds(beside, n)) && (!p.inside || (await inside(p.inside)));
  const inside = async (names) => {
    const items = await list(path);
    return names.every((n) => holds(items, n));
  };
  const project = async () => {
    const items = await list(path);
    return SOURCE.find((mark) => holds(items, mark));
  };
  for (const kind of KINDS) {
    const proofs = called(kind, name) ? (kind.proofs ?? [{}]) : kind.any ? [{ inside: [kind.any] }] : [];
    for (const proof of proofs) {
      if (!(await proves(proof))) continue;
      const own = kind.common && (await project());
      return own ? { own } : { kind, proof };
    }
  }
  const own = await project();
  return own ? { own } : null;
}
