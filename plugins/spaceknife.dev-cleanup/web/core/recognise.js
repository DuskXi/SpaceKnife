// Whether a folder is one that a tool made: by what lies next to it and in it (kinds.js), not by its
// name alone, and not by what lies next to it alone.

import { JUNK, KINDS, SOURCE } from "./kinds.js";
import { isSame, nameOf, parentOf } from "./paths.js";

/** The first of a folder's items that is called so; null: none. `*` is any text, at the start of a name at
 *  least a letter; a name that ends in `/` is a folder's only. `items`: a Map of what is directly in it;
 *  `path`: where that is, which says whether `Bin` is `bin`. */
function find(items, wanted, path) {
  const folder = wanted.endsWith("/");
  const [start, end] = (folder ? wanted.slice(0, -1) : wanted).split("*");
  for (const [key, item] of items) {
    const name = item.name ?? key;
    if (folder && item.kind !== "dir") continue;
    if (end === undefined ? isSame(name, start, path) : name.length >= start.length + end.length + (start ? 0 : 1) && isSame(name.slice(0, start.length), start, path) && isSame(name.slice(name.length - end.length), end, path)) return { ...item, name };
  }
  return null;
}
/** Whether a folder's items hold a name. */
export const holds = (items, name, path = "C:\\") => !!find(items, name, path);

/** @param list gives what is directly in a folder: a Map of its items, `partial` when that isn't all
 *  → { kind, proof }: it is one, and why (`proof` {}: by its name). With one of these there is more to say:
 *      `lacks`: nothing of the tool's lies in it; `extra`: names in it that aren't the tool's; `yours`:
 *      names of what somebody wrote by hand; `partial`: too much lies in it to see all; `unseen`: what
 *      lies in it could not be looked at
 *  → { own }: it is a project itself, whose mark is `own` (a build made right in the sources)
 *  → null: nothing says so */
export async function recognise(path, list) {
  const name = nameOf(path);
  const above = parentOf(path);
  const beside = above ? await list(above) : new Map();
  const has = (items, names) => names.every((n) => holds(items, n, path));
  /** The mark by which a folder in it belongs to the tool too; null: it has none. */
  const markIn = async ({ nested }, item) => {
    if (!nested || item.kind !== "dir" || (nested.in && !nested.in.some((n) => isSame(n, item.name, path)))) return null;
    const items = await list(item.path);
    return nested.some.map((n) => find(items, n, path)).find(Boolean) ?? null;
  };
  /** One thing of the tool's that lies in it, by name; null: nothing does. */
  const oneOf = async (kind, some) => {
    const items = await list(path);
    const one = some.map((n) => find(items, n, path)).find(Boolean);
    if (one) return one.name;
    for (const [key, item] of kind.nested ? items : []) {
      const mark = await markIn(kind, { ...item, name: item.name ?? key });
      if (mark) return `${item.name ?? key}/${mark.name}`;
    }
    return null;
  };
  const prove = async (kind, { beside: next, inside, some }) => {
    if (next && !has(beside, next)) return null;
    if (inside && !has(await list(path), inside)) return null;
    if (!some) return { kind, proof: { ...(next && { beside: next }), ...(inside && { inside }) } };
    const one = await oneOf(kind, some);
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
  const { only, yours = [] } = is.kind;
  const extra = [];
  for (const [key, item] of only && !is.lacks ? items : []) {
    const it = { ...item, name: item.name ?? key };
    if (![...only, ...JUNK].some((n) => holds(new Map([[key, it]]), n, path)) && !(await markIn(is.kind, it))) extra.push(it.name);
  }
  return { ...is, extra, yours: yours.filter((n) => holds(items, n, path)), partial: !!items.partial, unseen: !!items.failed };
}
