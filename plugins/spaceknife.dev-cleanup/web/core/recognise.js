// Whether a folder is one that a tool made: by what lies next to it and in it (kinds.js), not by its
// name alone, and not by what lies next to it alone.

import { JUNK, KINDS, SOURCE } from "./kinds.js";
import { isSame, nameOf, parentOf } from "./paths.js";

/** Whether an item is called so. `*` is any text; at the start of a name it is at least a letter. */
const isCalled = (name, wanted, path) => {
  if (!wanted.includes("*")) return isSame(name, wanted, path);
  const [start, end] = wanted.split("*");
  return name.length >= start.length + end.length + (start ? 0 : 1) && isSame(name.slice(0, start.length), start, path) && isSame(name.slice(name.length - end.length), end, path);
};
const isOneOf = (name, names, path) => names.some((n) => isCalled(name, n, path));

/** Whether a folder's items hold a name. `items`: a Map of what is directly in it; `path`: where that is,
 *  which says whether `Bin` is `bin`. */
export const holds = (items, name, path = "C:\\") => [...items].some(([key, item]) => isCalled(item.name ?? key, name, path));

/** @param list gives what is directly in a folder: a Map of its items, `partial` when that isn't all
 *  → { kind, proof }: it is one, and why (`proof` {}: by its name). With one of these there is more to say:
 *      `lacks`: nothing of the tool's lies in it; `extra`: names in it that aren't the tool's; `yours`:
 *      names of what somebody wrote by hand; `partial`: too much lies in it to see all
 *  → { own }: it is a project itself, whose mark is `own` (a build made right in the sources)
 *  → null: nothing says so */
export async function recognise(path, list) {
  const name = nameOf(path);
  const above = parentOf(path);
  const beside = above ? await list(above) : new Map();
  const has = (items, names) => names.every((n) => holds(items, n, path));
  const prove = async (kind, { beside: next, inside, some }) => {
    if (next && !has(beside, next)) return null;
    if (inside && !has(await list(path), inside)) return null;
    if (!some) return { kind, proof: { ...(next && { beside: next }), ...(inside && { inside }) } };
    const items = await list(path);
    const one = some.find((n) => holds(items, n, path));
    return one ? { kind, proof: { beside: next, inside: [one] } } : { kind, proof: { beside: next }, lacks: true };
  };
  let is = null;
  for (const kind of KINDS) {
    const proofs = kind.names.some((n) => isSame(name, n, path)) ? (kind.proofs ?? [{}])
      : (kind.proofs ?? []).filter((p) => kind.any && p.inside?.includes(kind.any)); // whatever it is called
    for (const p of proofs) if (!is || is.lacks) is = (await prove(kind, p)) ?? is;
  }
  if (is && !is.kind.common && !is.kind.only && !is.kind.yours) return is;
  const items = await list(path);
  const own = (!is || is.kind.common) && SOURCE.find((mark) => holds(items, mark, path));
  if (own) return { own };
  if (!is) return null;
  const { only, alike, yours = [] } = is.kind;
  const extra = [];
  for (const [key, item] of only && !is.lacks ? items : []) {
    if (isOneOf(item.name ?? key, [...only, ...JUNK], path)) continue;
    const inIt = alike && item.kind === "dir" ? await list(item.path) : new Map();
    if (!alike?.some((n) => holds(inIt, n, path))) extra.push(item.name ?? key);
  }
  return { ...is, extra, yours: yours.filter((n) => holds(items, n, path)), partial: !!items.partial };
}
