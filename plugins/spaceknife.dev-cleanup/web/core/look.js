// Looks through a scan. All it knows comes from the tools every plugin has: names, places, sizes and
// times. It can't read a file, and the page says so.
//
//   find   a few searches of the whole scan for folders whose name, or what lies in them, suggests that a
//          tool made them (not a walk: a scan can have hundreds of thousands of folders);
//   check  what lies next to each and in it: the proof (recognise.js);
//   sort   the project each belongs to: the nearest folder above it with the mark of one; and whether it is
//          only on this computer: what a cloud program keeps in sync is deleted elsewhere too;
//   dates  when a file of each project was last written.
//
// The largest are looked at first, and each is told of as soon as it is known for good: what a folder
// lies in is always looked at before it.

import { cacheAt, cacheQuery } from "./caches.js";
import { datesFrom, NO_DATES } from "./dates.js";
import { ALONE, DOUBTS, KINDS, LOCKS, PROJECT, PYTHON_LISTS, REPOSITORY, SOURCE, SPECIAL, UNSURE } from "./kinds.js";
import { inGroups, insideAny, isInside, isInstalled, isSame, isTooHigh, named, nameOf, parentOf, pattern, separator, way } from "./paths.js";
import { each, MOST, reader, together } from "./reader.js";
import { holds, recognise } from "./recognise.js";

/** Smaller folders are left out, and the page says so: thousands of them would hide the large ones. */
export const SMALLEST = 1 << 20;

/** The names SpaceKnife's own rules know (crates/sk-core/src/insights/builtin.toml). A folder with one
 *  of them that `cleanup_candidates` does not give is part of an installed program, or a rule of the
 *  user's keeps it. */
export const RULED = ["node_modules", ".venv", "venv", ".tox", ".nox", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".parcel-cache", ".turbo", ".next", ".nuxt", ".svelte-kit", ".vite", ".docusaurus", ".angular", ".vs", "target", "build", "dist", "DerivedDataCache"];

const MADE = [...new Set([...KINDS.flatMap((k) => k.names), ...Object.keys(UNSURE)])];
const FROM = KINDS.flatMap((k) => k.from ?? []);
const COMMON = KINDS.filter((k) => k.from).flatMap((k) => k.names);
/** What makes a folder a project, but for version control. */
const MARKS = SOURCE.filter((n) => !REPOSITORY.includes(n));
const isOne = (list, path) => list.some((n) => isSame(n, nameOf(path), path));

/** By name; by name and what lies in them; by what lies in them, whatever they are called. */
const FOLDERS = [
  named([...KINDS.filter((k) => !k.from && !k.seek).flatMap((k) => k.names), ...Object.keys(UNSURE)]),
  ...KINDS.filter((k) => k.seek).map((k) => `<${named(k.names)} child:<${named(k.seek)}>>`),
  `child:<${named(KINDS.flatMap((k) => k.any ?? []))}>`,
].join("|");

/** @param o `tools`: sk.tools; `scan`: one of list_scans; `under`: a folder of it, null: all of it;
 *  `signal` stops it, `ended` what may be asked later, too (`source`); `step({ what, done, total, at })` hears how far each of the four steps is, and which
 *  folder it is at; `found(out, p)`
 *  hears of a project as soon as it is known, and again when there is more of it (without `p`: of anything
 *  else that is new)
 *  → `out`: `projects`, `unsure`, `caches`; `cut`: there was too much to look at all of it; `missed`: how
 *    often something could not be looked at (deleted meanwhile, say); `unplaced`: whether where they are is
 *    among that; `dates(f)`, `source(p)`: see below */
export async function look({ tools, scan, under = null, signal, ended, step = () => {}, found = () => {} }) {
  // stops everything under way, too, when one part of it fails for good
  const stop = new AbortController();
  if (signal?.aborted) throw signal.reason;
  signal?.addEventListener("abort", () => stop.abort(signal.reason), { once: true });
  const ask = reader({ tools, scan, signal: stop.signal });
  const { call, tried, list, unread } = ask;
  const find = (query, path = under) => ask.find(query, path);
  const out = {
    projects: [], unsure: [], caches: [], unplaced: false,
    get cut() { return ask.cut; },
    get missed() { return ask.missed; },
  };
  const steps = { find: [0, 0], check: [0, 0], sort: [0, 0], dates: [0, 0] };
  const say = (what, done, total = 0, at = null) => {
    const now = steps[what];
    now[0] += done;
    now[1] += total;
    if (!stop.signal.aborted) step({ what, done: now[0], total: now[1], at });
  };
  /** The folders above a path that are in the scan, nearest first. */
  const above = function* (path) {
    while (path && !scan.roots.includes(path) && (path = parentOf(path))) yield path;
  };
  const lowerThan = (path, set) => [...above(path)].some((p) => set.has(p));
  /** The same for recognise.js: nothing is known of what lies next to a root of the scan. */
  const listFor = (hit) => (path) => (path === parentOf(hit) && scan.roots.includes(hit) ? new Map() : list(path));

  // -------------------------------------------------- find, check: what could be one, and is it

  const items = new Map(); // by path: { path, size, files, notes, kind, proof, … } or { …, doubt }
  const recognised = new Set(); // their paths
  let repositories = [];
  const links = new Map(); // folders with a file `.git` → linkOf()

  const seek = async () => {
    /** One of the searches the first step is made of. */
    const search = async (work) => {
      say("find", 0, 1);
      const r = await work;
      say("find", 1);
      return r;
    };
    // What SpaceKnife's rules say belongs, as a whole, to a program, a game, a cache: the largest first, so
    // that for a folder only those matter that are as large (with some room: sizes are counted differently).
    const rules = new Set();
    let known = Infinity; // all rules down to this size are known
    let offset = 0;
    let reading = Promise.resolve();
    const readRules = async (size) => {
      while (known > size) {
        const r = await call("cleanup_candidates", { limit: 200, offset, ...(under && { path: under }) });
        for (const c of r.candidates) if (!c.from_extension_pack) rules.add(c.path);
        offset += 200;
        known = r.more ? r.candidates.at(-1).size_on_disk : 0;
      }
    };
    const rulesFor = (size) => (known > size / 2 ? (reading = reading.then(() => readRules(size / 2))) : null);
    const large = `size-on-disk:>=${SMALLEST}`;
    const readCaches = async () => {
      const all = await find(cacheQuery());
      out.caches = all.filter((r) => r.size_on_disk >= SMALLEST).map((r) => ({ path: r.path, size: r.size_on_disk, cache: cacheAt(r.path) })).filter((r) => r.cache);
      found(out);
    };
    const [outermost, marks, places] = await Promise.all([
      search(find(`folder:<${FOLDERS}> ${large}`)),
      // names too common to search for (`bin`): next to the files that say what they are
      search(find(`<file:${named(FROM)}>`)),
      search(find(`<folder:${named(REPOSITORY)}>|<file:${named([".git"])}>`)),
      search(readRules(2 ** 50)),
      search(readCaches()),
    ]);
    repositories = places.map((g) => parentOf(g.path));
    for (const g of places) if (g.kind !== "folder") links.set(parentOf(g.path), null);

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

    let rest = []; // still to be looked at
    const seen = new Set();
    const open = new Set(); // looked at, and none or doubtful: projects may lie in it, a search gives the outermost only
    const placing = [];
    const add = (hits) => {
      const more = hits.filter((h) => !seen.has(h.path) && seen.add(h.path));
      rest.push(...more);
      say("check", 0, more.length);
    };
    const consider = async (hit) => {
      await rulesFor(hit.size_on_disk);
      if (isTaken(hit.path)) return say("check", 1);
      const is = await recognise(hit.path, listFor(hit.path));
      const why = !is && Object.keys(UNSURE).find((n) => isSame(n, nameOf(hit.path), hit.path));
      if (is?.kind || why) items.set(hit.path, { path: hit.path, size: hit.size_on_disk, files: hit.files, notes: [], ...is, ...(why && { doubt: [UNSURE[why]] }) });
      if (is?.kind && !is.lacks) {
        recognised.add(hit.path);
        placing.push(place(items.get(hit.path)));
        placing.at(-1).catch(() => {}); // (told of below)
      } else open.add(hit.path);
      say("check", 1, 0, hit.path);
    };
    /** Looks at folders, those that others lie in first: what lies in a recognised one is part of it, so one
     *  waits while anything above it is still to be looked at or, if `deeper`, searched. */
    const lookAtRest = async (deeper) => {
      for (;;) {
        const before = rest.length;
        rest = rest.filter((h) => !lowerThan(h.path, recognised));
        say("check", before - rest.length);
        const held = new Set([...rest.map((h) => h.path), ...open]);
        const ready = rest.filter((h) => !lowerThan(h.path, held));
        rest = rest.filter((h) => lowerThan(h.path, held));
        if (ready.length) await each(ready.sort((a, b) => b.size_on_disk - a.size_on_disk), consider);
        else if (!deeper || !open.size) return;
        else {
          const now = new Set(open);
          open.clear();
          for (const some of inGroups(now)) {
            const inside = await tried(() => find(`folder:<${FOLDERS}> ${insideAny(some)} ${large}`), []);
            add(inside.filter((r) => r.kind === "folder" && lowerThan(r.path, now)));
          }
        }
      }
    };

    const beside = [];
    const readMarks = () => each(new Set(marks.map((m) => parentOf(m.path))), async (folder) => {
      const next = await list(folder);
      const kinds = KINDS.filter((k) => k.from?.some((f) => holds(next, f, folder)));
      beside.push(...[...next.values()].filter((i) => i.kind === "dir" && i.size_on_disk >= SMALLEST && kinds.some((k) => isOne(k.names, i.path))));
    });
    // what may lie in one of those waits for them, the rest doesn't
    const folders = outermost.filter((r) => r.kind === "folder");
    const later = new Set(folders.filter((r) => [...above(r.path)].some((p) => isOne(COMMON, p))));
    add(folders.filter((r) => !later.has(r)));
    await Promise.all([lookAtRest(false), readMarks()]);
    add([...later, ...beside]);
    await lookAtRest(true);
    await Promise.all(placing);
    // a doubtful folder with recognised ones in it only stands in their way
    const holding = new Set([...recognised].flatMap((p) => [...above(p)]));
    await each([...items.values()].filter((i) => !recognised.has(i.path) && !holding.has(i.path)), place);
  };

  // -------------------------------------------------- sort: whose they are, and where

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
  /** "worktree", or "linked" when it may as well be a submodule: both have a file for `.git`, and only
   *  the main repository's list of worktrees tells them apart. */
  const linkOf = (folder) => {
    if (!links.get(folder)) links.set(folder, findLink(folder));
    return links.get(folder);
  };
  const findLink = async (folder) => {
    const main = await nearest(folder, (at) => at.get(".git")?.kind === "dir");
    if (!main) return "worktree";
    const trees = (await list((await list(main)).get(".git").path)).get("worktrees");
    const name = nameOf(folder);
    // (git adds a number to a name it has already)
    const isIt = (t) => isSame(t.slice(0, name.length), name, folder) && /^\d*$/.test(t.slice(name.length));
    return trees && [...(await list(trees.path)).values()].some((t) => isIt(t.name)) ? "worktree" : "linked";
  };

  /** What else somebody has in a folder a tool made: a repository, or a project right below it. */
  const guestIn = async ({ kind, path }) => {
    // where the tool puts such things itself: only right below the folder, `js` further down is anybody's
    const own = (kind.fetched ?? []).map((n) => path + separator(path) + n);
    const isOwn = (at) => own.some((o) => at === o || isInside(at, o));
    const guest = repositories.find((r) => (r === path || isInside(r, path)) && !isOwn(r));
    if (guest) return [DOUBTS.repository, { name: way(guest, path) }];
    if (!kind.common || kind.only || kind.deps) return null;
    const right = (await belowOf(path))?.filter((r) => !isOwn(r));
    if (!right) return [DOUBTS.unseen];
    return right.length ? [DOUBTS.project, { name: nameOf(right[0]) }] : null;
  };
  /** The folders right in a folder that have the mark of a project, null: not known. One search for all
   *  folders that wait for an answer: each looks at the whole scan. */
  const belowOf = together(async (paths) => {
    const out = new Map();
    // (what lies in a folder that nothing but a tool makes is the tool's; its name may be in the path itself)
    const isTools = (at, path) => SPECIAL.some((n) => isSame(n, nameOf(at), at) && !path.split(separator(path)).some((part) => isSame(part, n, path)));
    for (const some of inGroups(paths)) {
      const found = await tried(() => find(insideAny(some, `[^\\\\/]+[\\\\/](?:${MARKS.map(pattern).join("|")})$`)), null);
      const at = found && found.length < MOST ? new Set(found.filter((r) => r.kind !== "folder").map((r) => parentOf(r.path))) : null;
      for (const path of some) out.set(path, at && [...at].filter((a) => parentOf(a) === path && !isTools(a, path)));
    }
    return out;
  });

  /** Everything that speaks against a folder that was recognised. */
  const doubtsOf = async (item, project) => {
    const { kind, path, proof, lacks, extra, yours, partial, unseen } = item;
    const doubts = [];
    if (extra?.length) doubts.push([DOUBTS.extra, { names: extra }]);
    if (lacks) doubts.push([DOUBTS.lacks, { names: proof.beside }]);
    if (yours?.length) doubts.push([DOUBTS.yours, { names: yours }]);
    if (partial) doubts.push([DOUBTS.partial]);
    const guest = await guestIn(item);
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
    const from = parentOf(path); // (null above `~`: what lies there isn't known, so it is asked for itself)
    const above = top || !from ? { holds: true } : await placeOf(from);
    if (!above?.holds) return above;
    const r = await tried(() => call("describe", { path, top: 0 }), null);
    if (!r) out.unplaced = true;
    const at = r?.location;
    return at ? { sync: at.synced_by ?? [], drive: at.drive ?? null, holds: at.holds_synced_folder_of ?? null } : null;
  };

  const projects = new Map();
  /** Puts what was recognised, or is doubtful, where it belongs. */
  const place = async (item) => {
    say("sort", 0, 1);
    const { kind, path } = item;
    const project = await projectOf(path);
    // (without a project: somebody's folder that happens to be called `build`, say)
    if (project || kind?.alone) await placeIn(project, item);
    say("sort", 1);
  };
  const placeIn = async (project, item) => {
    const { kind, path } = item;
    const repository = project && (await repositoryOf(project));
    if (kind) {
      const [first, ...rest] = await doubtsOf(item, project);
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
    if (item.doubt) {
      out.unsure.push({ ...item, project });
      return found(out);
    }
    // what is in no project stands for itself
    const key = project ?? path;
    const link = links.has(key) ? await linkOf(key) : null;
    if (!projects.has(key)) {
      projects.set(key, { path: key, repository, alone: !project, name: nameIn(key, repository), items: [], size: 0, link });
      out.projects.push(projects.get(key));
    }
    const p = projects.get(key);
    p.items.push(item);
    p.items.sort((a, b) => b.size - a.size);
    p.size += item.size;
    found(out, p);
  };

  // -------------------------------------------------- dates (dates.js)

  /** Finds out when every project was last in use, the largest first; `f` hears of each. Only dates change: call
   *  it once the list is shown. When its sources changed is not known yet where a tool wrote something later. */
  out.dates = (f) => whole(async () => {
    const worktrees = [];
    await each(links.keys(), async (folder) => (await linkOf(folder)) === "worktree" && worktrees.push(folder));
    const known = { made: [...items.values()].filter((i) => i.kind).map((i) => i.path), worktrees };
    const dates = datesFrom({ ask, ...known });
    later = datesFrom({ ask: reader({ tools, scan, signal: ended }), ...known });
    say("dates", 0, out.projects.length);
    await each([...out.projects].sort((a, b) => b.size - a.size), async (p) => {
      Object.assign(p, await tried(() => dates.lastOf(p), NO_DATES));
      say("dates", 1, 0, p.path);
      f(p);
    });
  });
  let later = null;
  const sources = new Map();
  /** Finds that out for one project, once dates() has got to it; it goes on when the search was stopped. */
  out.source = (p) => {
    if (p.changed !== undefined || p.last === undefined) return Promise.resolve();
    const nothing = { changed: null, file: null };
    if (!sources.has(p)) sources.set(p, later.sourceOf(p).catch(() => nothing).then((known) => void Object.assign(p, known)));
    return sources.get(p);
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
  return out;
}

/** `app`, or `mono/apps/web` for a part of a repository. */
const nameIn = (path, repository) => (repository && repository !== path ? `${nameOf(repository)}/${way(path, repository)}` : nameOf(path));
