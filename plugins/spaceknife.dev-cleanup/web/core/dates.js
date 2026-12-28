// When somebody last worked on each project, as far as the dates of files tell.
//
// Every search looks at every item of the scan, whatever folder it is for: with millions of items, one that
// is worded anew for each project keeps the processor busy for minutes. So all searches here are for names
// only, in the same few wordings, whose results the program remembers; and when the sources themselves
// changed is asked only for projects somebody looks at.

import { KINDS, REPOSITORY, SPECIAL } from "./kinds.js";
import { insideAny, inGroups, isInside, named, separator, way } from "./paths.js";

/** Dates that aren't known. (Before anybody looked, a project has none of these.) `last`: when anything was
 *  written in it or in the repository around it, but for what version control keeps; `changed`: when its
 *  sources were, and which `file` that was; `made`: when a tool wrote what it makes, and `around`: when
 *  anything else in the repository was written, each only when that was later; `blind`: something could not
 *  be read. */
export const NO_DATES = { last: null, changed: null, file: null, made: null, around: null, blind: false };

/** When a project was last in use: its sources, what tools made in it, or the repository around it, whichever
 *  was written last. null: not known (yet), so it never counts as old. */
export const lastWork = (p) => (p.blind ? null : (p.last ?? null));

const ROWS = 100; // of the files written last, to find one of the sources among them
const FEW = 6;
const MADE = [...new Set(KINDS.flatMap((k) => k.names))];

/** @param o `ask`: reader(); `made`: paths of what tools made; `worktrees`: folders that are git worktrees;
 *  → `lastOf(p)`: its dates, without `changed` and `file` when a tool wrote something later than those;
 *    `sourceOf(p)`: these two */
export function datesFrom({ ask, made, worktrees }) {
  const { call, find, unread } = ask;
  /** The names but for those in the path itself: a name counts for all folders above a file, too. */
  const notIn = (names, path) => names.filter((n) => !path.split(separator(path)).some((part) => part.toLowerCase() === n.toLowerCase()));
  /** The files in a folder that were written last, newest first: [{ at (ms), path }]; `without`: conditions. */
  const newest = async (folder, without) => {
    const r = await call("find", { syntax: "everything", query: `!<${without.join("|")}>`, path: folder, sort: "modified", limit: ROWS });
    return r.results.map((x) => ({ at: Date.parse(x.modified), path: x.path })).filter((x) => !Number.isNaN(x.at));
  };
  /** Never a sign of work on a folder: what version control keeps, and other worktrees that lie in it. */
  const inner = (folder) => worktrees.filter((w) => isInside(w, folder));
  const apart = (folder) => inGroups(inner(folder)).slice(0, 1).map((some) => insideAny(some));
  const lasts = new Map();
  /** The files written last anywhere in a folder, by whomever. */
  const last = (folder) => {
    if (!lasts.has(folder)) lasts.set(folder, newest(folder, [named(REPOSITORY), ...apart(folder)]));
    return lasts.get(folder);
  };

  const madeIn = (p) => made.filter((m) => isInside(m, p.path));
  const isMade = (path, p, inside) => inside.some((m) => path === m || isInside(path, m)) || way(path, p.path).split("/").some((n) => SPECIAL.includes(n));

  const lastOf = async (p) => {
    const files = await last(p.path);
    if (!files.length) return NO_DATES;
    const there = p.repository && p.repository !== p.path ? (await last(p.repository))[0] : null;
    const around = there && !isInside(there.path, p.path) ? there.at : null; // (else it is one of the others)
    // something in it could not be read: what changed there is not known
    const blind = [...unread].some((u) => isInside(u, p.path) || (p.repository && isInside(u, p.repository)));
    const known = { ...NO_DATES, last: Math.max(files[0].at, around ?? 0), around, blind };
    const inside = madeIn(p);
    const source = p.alone ? files[0] : files.find((f) => !isMade(f.path, p, inside));
    return source ? { ...known, changed: source.at, file: source.path, made: source === files[0] ? null : files[0].at } : { ...known, made: files[0].at, changed: undefined, file: undefined };
  };

  /** The first of a folder's files, newest first, that no tool made: null: there is none; undefined: there are
   *  too many that one did to tell. */
  const sourceIn = async (folder, names, p, inside) => {
    const files = await newest(folder, [named([...REPOSITORY, ...notIn(names, folder)]), ...apart(folder)]);
    return files.find((f) => !isMade(f.path, p, inside)) ?? (files.length < ROWS ? null : undefined);
  };
  /** The file of a project's sources that was written last. */
  const sourceOf = async (p) => {
    const inside = madeIn(p);
    // outside of all folders that are called like something a tool makes; and in those that no tool made
    const names = notIn(MADE, p.path);
    const found = [await sourceIn(p.path, names, p, inside)];
    const others = names.length ? (await find(`folder:${named(names)} !<${named([...REPOSITORY, ...notIn(SPECIAL, p.path)])}>`, p.path)).filter((r) => r.kind === "folder" && !isMade(r.path, p, inside)) : [];
    if (others.length <= FEW) for (const o of others) found.push(await sourceIn(o.path, SPECIAL, p, inside));
    if (others.length > FEW || found.includes(undefined)) {
      // (rare: this looks at the path of every item)
      const files = await newest(p.path, [named([...REPOSITORY, ...notIn(SPECIAL, p.path)]), ...apart(p.path), ...inGroups(inside).slice(0, 1).map((some) => insideAny(some))]);
      found.splice(0, Infinity, files.find((f) => !isMade(f.path, p, inside)));
    }
    const source = found.filter(Boolean).sort((a, b) => b.at - a.at)[0];
    return { changed: source?.at ?? null, file: source?.path ?? null };
  };
  return { lastOf, sourceOf };
}
