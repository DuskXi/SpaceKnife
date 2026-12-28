// Panels of a design that aren't rows of sizes (design.js): all drives side by side, and folders on several
// levels at once. The program is asked for every number; what can't be told is said and not drawn.

import { nameOf } from "./paths.js";

/** How many levels there may be, and how much of the whole a folder has to be to get a place of its own, and
 *  one to be looked into. */
export const LEVELS = [2, 5];
const SEEN = 0.012;
const INTO = 0.03;
/** So many folders are looked into for one chart. */
const LOOKED = 36;

/** Every drive: `{ name, value, free, total }`, `value` what is used; the largest first. */
export async function drivesOf(ask) {
  const { drives = [] } = await ask("list_drives", {});
  return drives
    .filter((d) => d.total > 0 && Number.isFinite(d.free))
    .map((d) => ({ name: d.label ? `${d.path} ${d.label}` : d.path, drive: d.path, value: d.total - d.free, free: d.free, total: d.total }))
    .sort((a, b) => b.total - a.total);
}

/**
 * A folder and what is in it, level by level: rows `{ name, path, value, level, from, branch, dir }`, `from` where
 * it begins, as a part of the whole; `branch` which folder of the first level it is in. A folder comes before what
 * is in it, and beside each other the larger comes first.
 * @param worth `(item)` → its size, or how many files
 * @returns `{ rows, total, path, hidden }`; `hidden`: folders that would be large enough but were not looked into
 */
export async function levelsOf(ask, path, levels, worth) {
  const top = await ask("describe", { path, top: 1 });
  if (top.kind !== "dir") throw new Error(`${top.path} is not a folder`);
  const total = worth(top);
  if (!(total > 0)) throw new Error("there is nothing in it");
  const root = { name: nameOf(top.path) || top.path, path: top.path, value: total, level: 0, from: 0, branch: -1, dir: true, kids: [] };
  let [now, left, hidden] = [[root], LOOKED, 0];
  for (let level = 1; level <= levels && now.length; level++) {
    const into = now.filter((x) => x.dir && x.value >= INTO * total).sort((a, b) => b.value - a.value);
    hidden += Math.max(0, into.length - left);
    const some = into.slice(0, Math.max(0, left));
    left -= some.length;
    now = (
      await Promise.all(
        some.map(async (x) => {
          const { items = [] } = await ask("list_children", { path: x.path, limit: 200 });
          x.kids = items
            .map((i) => ({ name: i.name ?? nameOf(i.path), path: i.path, value: worth(i), level, dir: i.kind === "dir", class: i.class, modified: i.modified, kids: [] }))
            .filter((i) => i.value >= SEEN * total)
            .sort((a, b) => b.value - a.value);
          return x.kids;
        }),
      )
    ).flat();
  }
  const rows = [];
  const walk = (x) => {
    rows.push(x);
    let at = x.from;
    for (const [i, k] of x.kids.entries()) {
      k.from = at;
      k.branch = x.level ? x.branch : i;
      at += k.value / total;
      walk(k);
    }
  };
  walk(root);
  return { rows: rows.map(({ kids: _, ...x }) => x), total, path: top.path, hidden };
}
