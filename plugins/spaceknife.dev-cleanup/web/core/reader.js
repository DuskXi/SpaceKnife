// Asks the program about one scan, and remembers what it was told.

import { separator } from "./paths.js";

/** Results of one search, or items of one folder, that are looked at; the page says when there were more. */
export const MOST = 4000;
const PAGE = 500;
const AT_ONCE = 4;

/** Runs `f` on each of some items, a few at a time. */
export async function each(items, f) {
  const queue = [...items];
  const work = async () => {
    while (queue.length) await f(queue.shift());
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
}

/** @param o `tools`: sk.tools; `scan`: one of list_scans; `signal` stops it
 *  → `missed`: how often something could not be looked at (deleted meanwhile, say); `cut`: there was too
 *    much to look at all of it; `unread`: folders that could not be read when the scan was made; and the
 *    questions, below */
export function reader({ tools, scan, signal }) {
  const r = { missed: 0, cut: false, unread: new Set() };
  r.call = async (name, args) => {
    signal?.throwIfAborted();
    return tools.call(name, { scan_id: scan.scan_id, ...args }, { signal });
  };
  /** What can fail without the rest: then it is counted, and `instead` stands for it. */
  r.tried = async (work, instead) => {
    try {
      return await work();
    } catch (e) {
      if (signal?.aborted) throw e;
      r.missed++;
      return instead;
    }
  };
  /** Everything a query finds in a folder; `path` null: in the whole scan. */
  r.find = async (query, path) => {
    const all = [];
    for (let more = true; more; ) {
      const a = await r.call("find", { syntax: "everything", query, limit: PAGE, offset: all.length, ...(path && { path }) });
      all.push(...a.results);
      more = a.more && a.results.length > 0;
      if (more && all.length >= MOST) return (r.cut = true), all;
    }
    return all;
  };
  const read = async (path) => {
    const items = new Map();
    for (let offset = 0, more = true; more; offset += PAGE) {
      if (offset >= MOST) return (r.cut = items.partial = true), items;
      const a = await r.call("list_children", { path, sort: "name", limit: PAGE, offset });
      for (const i of a.items) {
        items.set(separator(i.path) === "/" ? i.name : i.name.toLowerCase(), i);
        if (i.flags?.some((f) => f === "access_denied" || f === "error")) r.unread.add(i.path);
      }
      more = offset + PAGE < a.total;
    }
    return items;
  };
  /** What is directly in a folder, by name: a Map, `failed` when it could not be looked at, `partial` when
   *  that isn't all. Each folder is asked for once. */
  const lists = new Map();
  r.list = (path) => {
    if (!lists.has(path)) lists.set(path, r.tried(() => read(path), Object.assign(new Map(), { failed: true })));
    return lists.get(path);
  };
  return r;
}
