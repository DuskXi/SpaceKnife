// Looks through a scan. All it knows comes from the tools every plugin has: names, places, sizes and
// times. It can't read a file, and the page says so.
//
//   1. searches of the whole scan for folders whose name, or what lies in them, suggests that a tool
//      made them (a few searches, not a walk: a scan can have hundreds of thousands of folders);
//   2. what lies next to each and in it: the proof (recognise.js);
//   3. the project each belongs to: the nearest folder above it with the mark of one;
//   4. whether it is only on this computer: what a cloud program keeps in sync is deleted elsewhere too;
//   5. when a file of the project was last written.

import { cacheAt, cacheQuery } from "./caches.js";
import { ALONE, DOUBTS, KINDS, LOCKS, PROJECT, PYTHON_LISTS, REPOSITORY, SOURCE, UNSURE } from "./kinds.js";
import { insideOf, isInside, isInstalled, isSame, isTooHigh, nameOf, parentOf, separator, way } from "./paths.js";
import { holds, recognise } from "./recognise.js";

/** Smaller folders are left out, and the page says so: thousands of them would hide the large ones. */
export const SMALLEST = 1 << 20;
/** Results of one search, or items of one folder, that are looked at; the page says when there were more. */
const MOST = 4000;
const PAGE = 500;
const AT_ONCE = 4;

/** The names SpaceKnife's own rules know (crates/sk-core/src/insights/builtin.toml). A folder with one
 *  of them that `cleanup_candidates` does not give is part of an installed program, or a rule of the
 *  user's keeps it. */
export const RULED = ["node_modules", ".venv", "venv", ".tox", ".nox", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".parcel-cache", ".turbo", ".next", ".nuxt", ".svelte-kit", ".vite", ".docusaurus", ".angular", ".vs", "target", "build", "dist", "DerivedDataCache"];

const MADE = [...new Set([...KINDS.flatMap((k) => k.names), ...Object.keys(UNSURE)])];
/** Names nothing but a tool's folder has. */
const SPECIAL = KINDS.filter((k) => !k.common).flatMap((k) => k.names);
const FROM = [...new Set(KINDS.flatMap((k) => k.from ?? []))];
const isOne = (list, path) => list.some((n) => isSame(n, nameOf(path), path));

const wholeNames = (list) => [...new Set(list)].map((n) => (n.includes("*") ? n : `wfn:${n}`));
const anyOf = (list) => wholeNames(list).join("|");
/** By name; by name and what lies in them; by what lies in them, whatever they are called. */
const FOLDERS = [
  anyOf([...KINDS.filter((k) => !k.from && !k.seek).flatMap((k) => k.names), ...Object.keys(UNSURE)]),
  ...KINDS.filter((k) => k.seek).map((k) => `<${anyOf(k.names)} child:<${anyOf(k.seek)}>>`),
  `child:<${anyOf(KINDS.flatMap((k) => k.any ?? []))}>`,
].join("|");

/** The names nothing but a tool's folder has, to leave out what lies in such folders below one. A name in a
 *  query counts for every folder a file is in, those above it too: one that is in the path itself would
 *  leave out everything. */
const namesFor = (path) => wholeNames(SPECIAL.filter((n) => !path.split(separator(path)).some((part) => isSame(part, n, path))));

async function each(items, f) {
  const queue = [...items];
  const work = async () => {
    while (queue.length) await f(queue.shift());
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
}

/** @param o `tools`: sk.tools; `scan`: one of list_scans; `under`: a folder of it, null: all of it;
 *  `signal` stops it; `step({ what, done, total })` hears how far it is
 *  → `projects`, `unsure`, `caches`; `cut`: there was too much to look at all of it; `missed`: how often
 *    something could not be looked at (deleted meanwhile, say); `unplaced`: whether where they are is among
 *    that; `dates(f)`, see below */
export async function look({ tools, scan, under = null, signal, step = () => {} }) {
  const out = { projects: [], unsure: [], caches: [], cut: false, missed: 0, unplaced: false };
  // stops everything under way, too, when one part of it fails for good
  const stop = new AbortController();
  if (signal?.aborted) throw signal.reason;
  signal?.addEventListener("abort", () => stop.abort(signal.reason), { once: true });
  const call = async (name, args) => {
    stop.signal.throwIfAborted();
    return tools.call(name, { scan_id: scan.scan_id, ...args }, { signal: stop.signal });
  };
  const say = (what, done, total) => stop.signal.aborted || step({ what, done, total });
  /** What can fail without the rest: then it is counted, and `instead` stands for it. */
  const tried = async (work, instead) => {
    try {
      return await work();
    } catch (e) {
      if (stop.signal.aborted) throw e;
      out.missed++;
      return instead;
    }
  };

  const find = async (query, path = under) => {
    const all = [];
    for (let more = true; more; ) {
      const r = await call("find", { syntax: "everything", query, limit: PAGE, offset: all.length, ...(path && { path }) });
      all.push(...r.results);
      more = r.more && r.results.length > 0;
      if (more && all.length >= MOST) return (out.cut = true), all;
    }
    return all;
  };
  /** Folders that could not be read when the scan was made. */
  const unread = new Set();
  const read = async (path) => {
    const items = new Map();
    for (let offset = 0, more = true; more; offset += PAGE) {
      if (offset >= MOST) return (out.cut = items.partial = true), items;
      const r = await call("list_children", { path, sort: "name", limit: PAGE, offset });
      for (const i of r.items) {
        items.set(separator(i.path) === "/" ? i.name : i.name.toLowerCase(), i);
        if (i.flags?.some((f) => f === "access_denied" || f === "error")) unread.add(i.path);
      }
      more = offset + PAGE < r.total;
    }
    return items;
  };
  /** What is directly in a folder, by name. Each folder is asked for once. */
  const lists = new Map();
  const list = (path) => {
    if (!lists.has(path)) lists.set(path, tried(() => read(path), Object.assign(new Map(), { failed: true })));
    return lists.get(path);
  };
  /** The folders above a path that are in the scan, nearest first. */
  const above = function* (path) {
    while (path && !scan.roots.includes(path) && (path = parentOf(path))) yield path;
  };
  /** The same for recognise.js: nothing is known of what lies next to a root of the scan. */
  const listFor = (hit) => (path) => (path === parentOf(hit) && scan.roots.includes(hit) ? new Map() : list(path));

  // -------------------------------------------------- 1, 2: what could be one, and is it

  const items = new Map(); // by path: { path, size, files, notes, kind, proof, … } or { …, doubt }
  let done = 0;
  let total = 0;

  const seek = async () => {
    say("find", done, total);
    // what SpaceKnife's rules say belongs, as a whole, to a program, a game, a cache
    const rules = new Set();
    for (let offset = 0, more = true; more; offset += 200) {
      const r = await call("cleanup_candidates", { limit: 200, offset, ...(under && { path: under }) });
      for (const c of r.candidates) if (!c.from_extension_pack) rules.add(c.path);
      more = r.more && r.candidates.at(-1).size_on_disk >= SMALLEST;
    }
    /** Whether a rule took a folder for its name alone: that it is called `build` says nothing about
     *  what lies in it. The top of the search may lie in such a folder itself. */
    const byName = (path) => {
      if (isOne(MADE, path)) return true;
      if (path !== under && !scan.roots.includes(path)) return false;
      for (let p = parentOf(path); p; p = parentOf(p)) if (isOne(RULED, p)) return true;
      return false;
    };
    const isTaken = (path) => {
      if (isInstalled(path)) return true;
      const rule = [path, ...above(path)].find((p) => rules.has(p));
      return rule ? !byName(rule) : isOne(RULED, path);
    };

    const search = async (inside) => {
      const where = inside ? ` ${insideOf(inside)}` : "";
      const all = await find(`folder: <${FOLDERS}>${where} size-on-disk:>=${SMALLEST}`, inside ?? under);
      return all.filter((r) => r.kind === "folder");
    };
    const seen = new Set();
    const consider = async (hit) => {
      if (seen.has(hit.path)) return;
      seen.add(hit.path);
      if (isTaken(hit.path)) return;
      say("check", done, ++total);
      const is = await recognise(hit.path, listFor(hit.path));
      const why = !is && Object.keys(UNSURE).find((n) => isSame(n, nameOf(hit.path), hit.path));
      if (is?.kind || why) items.set(hit.path, { path: hit.path, size: hit.size_on_disk, files: hit.files, notes: [], ...is, ...(why && { doubt: [UNSURE[why]] }) });
      // projects may lie in what is none: a search gives the outermost folder only
      if (!is?.kind || is.lacks) await each(await tried(() => search(hit.path), []), consider);
      say("check", ++done, total);
    };
    await each(await search(null), consider);
    // names too common to search for (`bin`): next to the files that say what they are
    const marks = await find(`<file:<${anyOf(FROM)}>>`);
    await each(new Set(marks.map((m) => parentOf(m.path))), async (folder) => {
      const next = await list(folder);
      const kinds = KINDS.filter((k) => k.from?.some((f) => holds(next, f, folder)));
      const hits = [...next.values()].filter((i) => i.kind === "dir" && i.size_on_disk >= SMALLEST && kinds.some((k) => isOne(k.names, i.path)));
      for (const h of hits) await consider(h);
    });
  };

  // -------------------------------------------------- 3, 4: whose they are, and where

  /** The nearest folder, from one on upwards, whose items pass a test. */
  const nearest = async (folder, test) => {
    for (const p of [folder, ...above(folder)]) if (test(await list(p), p)) return p;
    return null;
  };
  const holdsOne = (names) => (at, path) => names.some((n) => holds(at, n, path));
  const repositoryOf = (folder) => nearest(folder, holdsOne(REPOSITORY));
  const projectOf = async (path) => {
    const p = await nearest(parentOf(path), (at, folder) => isTooHigh(folder) || holdsOne(PROJECT)(at, folder));
    return p && !isTooHigh(p) ? p : null;
  };
  /** Whether one of some files lies in a folder, or above it up to its repository. */
  const findsUpTo = async (folder, top, files) => {
    const at = await nearest(folder, (next, p) => holdsOne(files)(next, p) || p === top || !top);
    return !!at && holdsOne(files)(await list(at), at);
  };
  const worktrees = new Set();
  /** "worktree", or "linked" when it may as well be a submodule: both have a file for `.git`, and only
   *  the main repository's list of worktrees tells them apart. */
  const linkOf = async (folder) => {
    const main = await nearest(folder, (at) => at.get(".git")?.kind === "dir");
    if (!main) return "worktree";
    const trees = (await list((await list(main)).get(".git").path)).get("worktrees");
    const name = nameOf(folder);
    // (git adds a number to a name it has already)
    const isIt = (t) => isSame(t.slice(0, name.length), name, folder) && /^\d*$/.test(t.slice(name.length));
    return trees && [...(await list(trees.path)).values()].some((t) => isIt(t.name)) ? "worktree" : "linked";
  };

  /** What else somebody has in a folder a tool made: a repository, or a project right below it. */
  const guestIn = async ({ kind, path }, repositories) => {
    // where the tool puts such things itself: only right below the folder, `js` further down is anybody's
    const own = (kind.fetched ?? []).map((n) => path + separator(path) + n);
    const isOwn = (at) => own.some((o) => at === o || isInside(at, o));
    const guest = repositories.find((r) => (r === path || isInside(r, path)) && !isOwn(r));
    if (guest) return [DOUBTS.repository, { name: way(guest, path) }];
    if (!kind.common || kind.only || kind.deps) return null;
    // by their names only, how deep they lie is looked at here: a search for paths with a `*` in them takes
    // seconds in a large scan
    const elsewhere = [...namesFor(path), ...own.map(insideOf)];
    const found = await tried(() => find(`<file:<${anyOf(SOURCE.filter((n) => !REPOSITORY.includes(n)))}>> !<${elsewhere.join("|")}>`, path), null);
    if (!found || found.length >= MOST) return [DOUBTS.unseen];
    const right = found.map((r) => parentOf(r.path)).filter((r) => parentOf(r) === path && !isOwn(r));
    return right.length ? [DOUBTS.project, { name: nameOf(right[0]) }] : null;
  };

  /** Everything that speaks against a folder that was recognised. */
  const doubtsOf = async (item, project, repositories) => {
    const { kind, path, proof, lacks, extra, yours, partial, unseen } = item;
    const doubts = [];
    if (extra?.length) doubts.push([DOUBTS.extra, { names: extra }]);
    if (lacks) doubts.push([DOUBTS.lacks, { names: proof.beside }]);
    if (yours?.length) doubts.push([DOUBTS.yours, { names: yours }]);
    if (partial) doubts.push([DOUBTS.partial]);
    const guest = await guestIn(item, repositories);
    if (unseen || [...unread].some((u) => u === path || isInside(u, path))) doubts.push([DOUBTS.unseen]);
    if (guest) doubts.push(guest);
    if (kind.id === "venv" && !(await findsUpTo(parentOf(path), null, PYTHON_LISTS))) doubts.push([DOUBTS.list]);
    if (!project && kind.alone === "unsure") doubts.push([ALONE[kind.id]]);
    return doubts.filter((d, i) => doubts.findIndex((x) => x[0] === d[0]) === i); // each reason once
  };

  /** Where a folder is, when that isn't only this computer (docs/places.md): `sync`: who keeps it in sync,
   *  `drive`: what kind of drive it is on; null: an ordinary one. The top of the search says it for all
   *  that is in it, but for one with a synced folder somewhere in it (`holds`: whose): there it is asked
   *  further down. */
  const places = new Map();
  const placeOf = (path) => {
    if (!places.has(path)) places.set(path, findPlace(path));
    return places.get(path);
  };
  const findPlace = async (path) => {
    const top = path === under || scan.roots.includes(path);
    const above = top ? { holds: true } : await placeOf(parentOf(path));
    if (!above?.holds) return above;
    const r = await tried(() => call("describe", { path, top: 0 }), null);
    if (!r) out.unplaced = true;
    const at = r?.location;
    return at ? { sync: at.synced_by ?? [], drive: at.drive ?? null, holds: at.holds_synced_folder_of ?? null } : null;
  };

  const sort = async () => {
    const places = await find(`folder:<${anyOf(REPOSITORY)}>|<file:wfn:.git>`);
    const repositories = places.map((g) => parentOf(g.path));
    await each(places.filter((g) => g.kind !== "folder").map((g) => parentOf(g.path)), async (p) => {
      if ((await linkOf(p)) === "worktree") worktrees.add(p);
    });
    // the outermost of what was recognised; a doubtful folder with recognised ones in it only stands in
    // their way
    const all = [...items.values()];
    const recognised = all.filter((i) => i.kind && !i.lacks);
    const kept = all.filter((i) => !recognised.some((o) => isInside(i.path, o.path) || (!recognised.includes(i) && isInside(o.path, i.path))));

    const projects = new Map();
    await each(kept, async (item) => {
      const { kind, path } = item;
      const project = await projectOf(path);
      if (!project && !kind?.alone) return; // somebody's folder that happens to be called `build`, say
      const repository = project && (await repositoryOf(project));
      if (kind) {
        const [first, ...rest] = await doubtsOf(item, project, repositories);
        if (first) item.doubt = first;
        item.notes.push(...rest);
        if (kind.id === "node" && !(await findsUpTo(project ?? parentOf(path), repository, LOCKS))) item.notes.push(["没有找到锁文件（package-lock.json、pnpm-lock.yaml 等）：重新装到的版本可能和现在不一样。"]);
      }
      item.place = await placeOf(path);
      if (item.place?.holds) {
        const synced = [DOUBTS.synced, { names: item.place.holds }];
        if (item.doubt) item.notes.push(synced);
        else item.doubt = synced;
      }
      if (item.doubt) return void out.unsure.push({ ...item, project });
      // what is in no project stands for itself
      const key = project ?? path;
      if (!projects.has(key)) projects.set(key, { path: key, repository, alone: !project, name: nameIn(key, repository), items: [], size: 0, link: null });
      const p = projects.get(key);
      p.items.push(item);
      p.size += item.size;
    });
    for (const p of projects.values()) {
      p.items.sort((a, b) => b.size - a.size);
      if (!p.alone && (await list(p.path)).get(".git")?.kind === "file") p.link = worktrees.has(p.path) ? "worktree" : "linked";
    }
    out.projects = [...projects.values()];
    const caches = (await find(cacheQuery())).filter((r) => r.size_on_disk >= SMALLEST);
    out.caches = caches.map((r) => ({ path: r.path, size: r.size_on_disk, cache: cacheAt(r.path) })).filter((r) => r.cache);
  };

  // -------------------------------------------------- 5: when somebody last worked on it

  /** The file in a folder that was written last, leaving out what `without` finds: { at (ms), path }, or
   *  null when there is none. */
  const newest = async (folder, without) => {
    const r = await call("find", { syntax: "everything", query: `!<${without.join("|")}>`, path: folder, sort: "modified", limit: 1 });
    const at = Date.parse(r.results[0]?.modified);
    return Number.isNaN(at) ? null : { at, path: r.results[0].path };
  };
  /** Never a sign of work on a folder: what version control keeps, and other worktrees that lie in it. */
  const apart = (folder) => [...wholeNames(REPOSITORY), ...[...worktrees].filter((w) => isInside(w, folder)).slice(0, 40).map(insideOf)];
  const lasts = new Map();
  /** What was written last anywhere in a folder, by whomever. */
  const last = (folder) => {
    if (!lasts.has(folder)) lasts.set(folder, newest(folder, apart(folder)));
    return lasts.get(folder);
  };

  /** When a project's sources last changed (`changed`), when a tool last wrote what it made (`made`: only
   *  when that was later), and when anything else in the repository around it was written, if that was later still (`around`). */
  const datesOf = async (p) => {
    const none = { changed: null, made: null, around: null, blind: false };
    const now = await last(p.path);
    if (!now) return none;
    const there = p.repository && p.repository !== p.path ? await last(p.repository) : null;
    const around = there && !isInside(there.path, p.path) ? there.at : null; // (else it is one of the others)
    // something in it could not be read: what changed there is not known
    const blind = [...unread].some((u) => isInside(u, p.path) || (p.repository && isInside(u, p.repository)));
    if (p.alone) return { ...none, changed: now.at, blind };
    const made = [...items.values()].filter((i) => i.kind && isInside(i.path, p.path)).sort((a, b) => b.size - a.size).map((i) => i.path);
    const isMade = made.some((m) => isInside(now.path, m)) || way(now.path, p.path).split("/").some((n) => SPECIAL.includes(n));
    if (!isMade) return { ...none, changed: now.at, around, blind };
    // the newest of all is known: this one is only to say when the sources themselves changed
    const source = await newest(p.path, [...apart(p.path), ...namesFor(p.path), ...made.slice(0, 60).map(insideOf)]);
    return { changed: source?.at ?? null, made: now.at, around, blind };
  };
  /** Finds out the dates of every project, the largest first; `f` hears of each. Only dates change: call
   *  it once the list is shown. A project gets all of its dates or none. */
  out.dates = async (f) => {
    let n = 0;
    const all = [...out.projects].sort((a, b) => b.size - a.size);
    await whole(() => each(all, async (p) => {
      Object.assign(p, await tried(() => datesOf(p), { changed: null, made: null, around: null, blind: false }));
      say("dates", ++n, all.length);
      f(p);
    }));
  };

  /** Runs a part; when it fails, the rest of what is under way stops with it. */
  const whole = async (part) => {
    try {
      await part();
    } catch (e) {
      stop.abort(e);
      throw e;
    }
  };
  await whole(seek);
  await whole(sort);
  return out;
}

/** `app`, or `mono/apps/web` for a part of a repository. */
const nameIn = (path, repository) => (repository && repository !== path ? `${nameOf(repository)}/${way(path, repository)}` : nameOf(path));

/** When a project was last in use, as far as the dates of files tell: its sources, what tools made in it,
 *  or the repository around it, whichever was written last. null: not known (yet), so it never counts as
 *  old. */
export const lastWork = (p) => (p.changed == null || p.blind ? null : Math.max(p.changed, p.made ?? 0, p.around ?? 0));
