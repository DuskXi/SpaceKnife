// Panels of a design that aren't rows of sizes (design.js): all drives side by side, and folders on several
// levels at once. The program is asked for every number; what can't be told is said and not drawn.

import { whereHomeIs } from "./design.js";
import { flat, nameOf, onWindows, samePath } from "./paths.js";
import { largeIn } from "./survey.js";
import { compared, unevenly, unreadIn } from "./seen.js";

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
/** The largest first; as large as each other, by name: always the same picture. */
const bySize = (a, b) => b.value - a.value || (a.path < b.path ? -1 : 1);
export async function levelsOf(ask, path, levels, worth, files = false) {
  const top = await ask("describe", { path, top: 1 });
  if (top.kind !== "dir") throw new Error(`${top.path} is not a folder`);
  const total = worth(top);
  if (!(total > 0)) throw new Error("there is nothing in it");
  const root = { name: nameOf(top.path) || top.path, path: top.path, value: total, level: 0, from: 0, branch: -1, dir: true, kids: [] };
  let [now, left, hidden] = [[root], LOOKED, 0];
  const unseen = []; // what couldn't be read, as far as it was come upon; `unread`: how many more there are further down
  let unread = 0;
  // (all of them in one go, where the program can, and what kind of files each is; by size only)
  const large = files ? null : await largeIn(ask, top.path, SEEN * total);
  // (the user's folder is `~` wherever it is: what is above it has to be known)
  if (large && (await whereHomeIs([...large, { path: top.path }], ask))) {
    const key = (p) => flat(p).replace(onWindows(p) ? /[\\/]$/ : /\/$/, "");
    const full = (x) => x.full ?? x.path;
    const above = (x) => key(full(x).slice(0, full(x).length - nameOf(full(x)).length));
    const at = new Map([[key(full(large.find((x) => samePath(x.path, top.path)) ?? top)), root]]);
    for (const x of large.filter((y) => !samePath(y.path, top.path)).sort((a, b) => full(a).length - full(b).length)) {
      const around = at.get(above(x));
      if (!around || around.level >= levels) continue;
      const k = { name: nameOf(x.path), path: x.path, value: x.size, level: around.level + 1, dir: x.dir, class: x.class, modified: x.modified, kids: [] };
      around.kids.push(k);
      at.set(key(full(x)), k);
    }
    for (const x of at.values()) x.kids.sort(bySize);
    unseen.push(...unreadIn((await ask("list_children", { path: top.path, limit: 200 })).items));
    unread = root.kids.reduce((n, k) => n + (large.find((x) => x.path === k.path)?.unread ?? 0), 0);
    now = [];
  }
  for (let level = 1; level <= levels && now.length; level++) {
    const into = now.filter((x) => x.dir && x.value >= INTO * total).sort((a, b) => b.value - a.value);
    hidden += Math.max(0, into.length - left);
    const some = into.slice(0, Math.max(0, left));
    left -= some.length;
    now = (
      await Promise.all(
        some.map(async (x) => {
          const { items = [] } = await ask("list_children", { path: x.path, limit: 200 });
          unseen.push(...unreadIn(items));
          x.kids = items
            .map((i) => ({ name: i.name ?? nameOf(i.path), path: i.path, value: worth(i), level, dir: i.kind === "dir", class: i.class, modified: i.modified, kids: [] }))
            .filter((i) => i.value >= SEEN * total)
            .sort(bySize);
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
  return { rows: rows.map(({ kids: _, ...x }) => x), total, path: top.path, hidden, unseen, unread };
}

/** So many folders are looked into, in both scans, to find where something changed. */
const FOLLOWED = 26;

/**
 * Where a folder changed since an earlier scan, followed down to the folders in which it happened: `Users` is no
 * answer when it was one folder far below it, and what grew and what shrank beside each other must not cancel out.
 * What came or went as a whole stays one row, and so does a folder in which very many things changed a little.
 * @param older the earlier scan's number
 * @returns `{ rows, was, total, path }`, rows `{ name, path, was, now, value }`, the largest change first; `name`:
 *   its way from `path`; `total`: how much more there is now
 */
export async function whereChanged(ask, path, older, scan_id) {
  const top = await ask("list_children", { path, limit: 500 });
  const at = top.folder?.path ?? path;
  const sides = [{ ask, scan_id }, { ask: (name, a) => ask(name, { scan_id: older, ...a }), scan_id: older }];
  const unseen = [];
  const both = async (p, now = null) => {
    const [a, b] = await Promise.all([now ?? ask("list_children", { path: p, limit: 500 }), sides[1].ask("list_children", { path: p, limit: 500 })]);
    return compared(a, b, sides);
  };
  const first = await both(at, top);
  unseen.push(...first.unseen);
  let [is, was] = [first.now, first.was];
  const large = (r) => Math.max(r.was, r.now);
  const open = (r) => r.dir && r.was > 0 && r.now > 0;
  const done = first.rows.filter((r) => !open(r));
  let left = FOLLOWED;
  // (the first level all of it, by size: a change of nothing may hide two large ones)
  let now = first.rows.filter(open).sort((a, b) => large(b) - large(a));
  for (let level = 0; now.length && left > 0; level++) {
    const into = level ? now.filter((r) => r.value).sort((a, b) => Math.abs(b.value) - Math.abs(a.value)) : now;
    const some = into.slice(0, left);
    done.push(...now.filter((r) => !some.includes(r)));
    left -= some.length;
    now = [];
    for (const [i, x] of (await Promise.all(some.map((r) => both(r.path).catch((e) => { if (e?.name === "AbortError" || e?.gone || e?.spent) throw e; return null; })))).entries()) {
      // (what one of the scans didn't see further down is no change of the folder around it)
      if (x) {
        const [now_, was_] = [some[i].now - x.now, some[i].was - x.was];
        (is -= now_), (was -= was_), unseen.push(...x.unseen);
        some[i] = { ...some[i], now: x.now, was: x.was, value: x.now - x.was };
      }
      const moved = (x?.rows ?? []).filter((r) => r.value).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
      const all = moved.reduce((n, r) => n + Math.abs(r.value), 0);
      // (many small ones are the folder's own doing)
      if (!moved.length || moved.slice(0, 4).reduce((n, r) => n + Math.abs(r.value), 0) < 0.6 * all) done.push(some[i]);
      else for (const r of moved) (open(r) ? now : done).push(r);
    }
  }
  const from = at.replace(/[\\/]+$/, "").length + 1;
  const rows = [...done, ...now].filter((r) => r.value).map(({ path: p, was, now, value, gone }) => ({ name: p.length > from && flat(p).startsWith(flat(at.replace(/[\\/]+$/, ""))) ? p.slice(from) : p, ...(!gone && { path: p }), was, now, value })).sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  return { rows, was, total: is - was, path: at, unseen, uneven: await unevenly(sides, at, unseen) };
}
