// Looks through a scan. All it knows comes from the tools every plugin has: names, places, sizes and
// times. It can't read a file, and the page says so.
//
//   1. searches of the whole scan for folders whose name, or what lies in them, suggests that a tool
//      made them (a few searches, not a walk: a scan can have hundreds of thousands of folders);
//   2. what lies next to each and in it: the proof (recognise.js);
//   3. the project each belongs to: the nearest folder above it with the mark of one;
//   4. when a file of the project last changed, leaving out what was found.

import { cacheAt, cacheQuery } from "./caches.js";
import { ALONE, KINDS, LOCKS, PROJECT, PYTHON_LISTS, UNSURE } from "./kinds.js";
import { insideOf, isInside, isInstalled, isTooHigh, nameOf, parentOf, relative } from "./paths.js";
import { holds, recognise } from "./recognise.js";

/** Smaller folders are left out, and the page says so: thousands of them would hide the large ones. */
export const SMALLEST = 1 << 20;
/** Results of one search that are looked at, the largest first; the page says when there were more. */
const MOST = 4000;
const PAGE = 500;
const AT_ONCE = 4;

/** The names SpaceKnife's own rules know (crates/sk-core/src/insights/builtin.toml). A folder with one
 *  of them that `cleanup_candidates` does not give is part of an installed program, or a rule of the
 *  user's keeps it. */
export const RULED = ["node_modules", ".venv", "venv", ".tox", ".nox", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache", ".parcel-cache", ".turbo", ".next", ".nuxt", ".svelte-kit", ".vite", ".docusaurus", ".angular", ".vs", "target", "build", "dist", "DerivedDataCache"];

const names = (list) => new Set(list.map((n) => n.toLowerCase()));
const MADE = names([...KINDS.flatMap((k) => k.names), ...Object.keys(UNSURE)]);
const BY_RULE = names(RULED);
/** Names nothing but a tool's folder has. */
const SPECIAL = KINDS.filter((k) => !k.common).flatMap((k) => k.names);
const FROM = [...new Set(KINDS.flatMap((k) => k.from ?? []))];

const anyOf = (list) => [...new Set(list)].map((n) => (n.includes("*") ? n : `wfn:${n}`)).join("|");
/** By name; by name and what lies in them; by what lies in them, whatever they are called. */
const FOLDERS = [
  anyOf([...KINDS.filter((k) => !k.from && !k.seek).flatMap((k) => k.names), ...Object.keys(UNSURE)]),
  ...KINDS.filter((k) => k.seek).map((k) => `<${anyOf(k.names)} child:<${anyOf(k.seek)}>>`),
  `child:<${anyOf(KINDS.flatMap((k) => k.any ?? []))}>`,
].join("|");

async function each(items, f) {
  const queue = [...items];
  const work = async () => {
    while (queue.length) await f(queue.shift());
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
}

/** @param o `tools`: sk.tools; `scan`: one of list_scans; `under`: a folder of it, null: all of it;
 *  `signal` stops it; `step({ what, done, total })` hears how far it is
 *  → { projects, unsure, caches, cut, dates }, see below */
export async function look({ tools, scan, under = null, signal, step = () => {} }) {
  const call = (name, args) => tools.call(name, { scan_id: scan.scan_id, ...args }, { signal });
  let cut = false;
  const find = async (query, path = under) => {
    const all = [];
    for (let more = true; more; ) {
      const r = await call("find", { syntax: "everything", query, limit: PAGE, offset: all.length, ...(path && { path }) });
      all.push(...r.results);
      more = r.more && r.results.length > 0;
      if (more && all.length >= MOST) return (cut = true), all;
    }
    return all;
  };
  /** What is directly in a folder, by lower-case name. Each folder is asked for once. */
  const lists = new Map();
  const list = (path) => {
    if (!lists.has(path)) lists.set(path, read(path));
    return lists.get(path);
  };
  const read = async (path) => {
    const items = new Map();
    for (let offset = 0, more = true; more && offset < MOST; offset += PAGE) {
      const r = await call("list_children", { path, sort: "name", limit: PAGE, offset });
      for (const i of r.items) items.set(i.name.toLowerCase(), i);
      more = offset + PAGE < r.total;
    }
    return items;
  };
  /** The folders above a path that are in the scan, nearest first. */
  const above = function* (path) {
    while (path && !scan.roots.includes(path) && (path = parentOf(path))) yield path;
  };
  const beside = async (path) => (scan.roots.includes(path) ? new Map() : list(parentOf(path)));

  // -------------------------------------------------- 1, 2: what could be one, and is it

  let done = 0;
  let total = 0;
  step({ what: "find", done, total });
  // what SpaceKnife's rules say belongs, as a whole, to a program, a game, a cache
  const rules = new Set();
  for (let offset = 0, more = true; more; offset += 200) {
    const r = await call("cleanup_candidates", { limit: 200, offset, ...(under && { path: under }) });
    for (const c of r.candidates) if (!c.from_extension_pack) rules.add(c.path);
    more = r.more && r.candidates.at(-1).size_on_disk >= SMALLEST;
  }
  /** Whether a rule took a folder for its name alone: that it is called `build` says nothing about what
   *  lies in it. The top of the search may lie in such a folder itself. */
  const byName = (path) => {
    if (MADE.has(nameOf(path).toLowerCase())) return true;
    if (path !== under && !scan.roots.includes(path)) return false;
    for (let p = parentOf(path); p; p = parentOf(p)) if (BY_RULE.has(nameOf(p).toLowerCase())) return true;
    return false;
  };
  const isTaken = (path) => {
    if (isInstalled(path)) return true;
    const rule = [path, ...above(path)].find((p) => rules.has(p));
    return rule ? !byName(rule) : BY_RULE.has(nameOf(path).toLowerCase());
  };

  const items = new Map(); // by path: { path, size, files, kind, proof } or { path, size, files, doubt }
  const seen = new Set();
  const consider = async (hit) => {
    if (seen.has(hit.path)) return;
    seen.add(hit.path);
    if (isTaken(hit.path)) return;
    step({ what: "check", done, total: ++total });
    const item = { path: hit.path, size: hit.size_on_disk, files: hit.files, notes: [] };
    const is = await recognise(hit.path, (p) => (p === parentOf(hit.path) ? beside(hit.path) : list(p)));
    const doubt = !is && UNSURE[nameOf(hit.path).toLowerCase()];
    if (is?.kind) items.set(hit.path, { ...item, kind: is.kind, proof: is.proof });
    else {
      if (doubt) items.set(hit.path, { ...item, doubt: [doubt] });
      // projects may lie in it: a search gives the outermost folder only
      await each(await search(hit.path), consider);
    }
    step({ what: "check", done: ++done, total });
  };
  const search = async (inside) => {
    const where = inside ? ` ${insideOf(inside, inside)}` : "";
    const all = await find(`folder: <${FOLDERS}>${where} size-on-disk:>=${SMALLEST}`, inside ?? under);
    return all.filter((r) => r.kind === "folder");
  };
  await each(await search(null), consider);
  // names too common to search for (`bin`): next to the files that say what they are
  const marks = await find(`<file:<${anyOf(FROM)}>> !<${anyOf(SPECIAL)}>`);
  await each(new Set(marks.map((m) => parentOf(m.path))), async (folder) => {
    const next = await list(folder);
    const hits = KINDS.filter((k) => k.from?.some((f) => holds(next, f))).flatMap((k) => k.names.map((n) => next.get(n.toLowerCase())));
    for (const h of hits) if (h?.kind === "dir" && h.size_on_disk >= SMALLEST) await consider(h);
  });

  // -------------------------------------------------- 3: whose they are

  const git = await find("folder:wfn:.git|<file:wfn:.git>");
  /** Repositories, worktrees and submodules, wherever they are. */
  const repositories = git.map((g) => parentOf(g.path));
  const gitOf = async (folder) => (await list(folder)).get(".git")?.kind;
  const repositoryOf = async (folder, whole = false) => {
    for (const p of [folder, ...above(folder)]) {
      const has = await gitOf(p);
      if (has && (!whole || has === "dir")) return p;
    }
    return null;
  };
  /** "worktree", or "linked" when it may as well be a submodule: both have a file for `.git`, and only
   *  the main repository's list of worktrees tells them apart. */
  const linkOf = async (folder) => {
    const main = await repositoryOf(folder, true);
    if (!main) return "worktree";
    const data = (await list(main)).get(".git").path;
    const trees = (await list(data)).get("worktrees");
    const name = nameOf(folder).toLowerCase();
    // (git adds a number to a name it has already)
    const known = trees && [...(await list(trees.path)).keys()].some((t) => t.startsWith(name) && /^\d*$/.test(t.slice(name.length)));
    return known ? "worktree" : "linked";
  };
  const projectOf = async (path) => {
    for (const p of above(path)) {
      if (isTooHigh(p)) return null;
      const next = await list(p);
      if (PROJECT.some((mark) => holds(next, mark))) return p;
    }
    return null;
  };
  const worktrees = new Set();
  await each(git.filter((g) => g.kind !== "folder").map((g) => parentOf(g.path)), async (p) => {
    if ((await linkOf(p)) === "worktree") worktrees.add(p);
  });
  /** Whether one of some file names lies in a folder, or above it up to its repository. */
  const findsUpTo = async (folder, top, files) => {
    for (const p of [folder, ...above(folder)]) {
      const next = await list(p);
      if (files.some((f) => holds(next, f))) return true;
      if (p === top || !top) return false;
    }
    return false;
  };

  // the outermost of what was recognised; a doubtful folder with recognised ones in it only stands in
  // their way
  const sure = [...items.values()].filter((i) => i.kind);
  const isIn = (i, others) => others.some((o) => isInside(i.path, o.path));
  const kept = [...items.values()].filter((i) => !isIn(i, sure) && (i.kind || !sure.some((o) => isInside(o.path, i.path))));

  const projects = new Map();
  const unsure = [];
  await each(kept, async (item) => {
    const { kind, path } = item;
    const project = await projectOf(path);
    const repository = project && (await repositoryOf(project));
    const place = { path: project, repository };
    if (kind) {
      const own = repositories.find((r) => (r === path || isInside(r, path)) && !kind.fetched?.some((f) => names(relative(r, path).split(/[\\/]/)).has(f)));
      if (own) item.doubt = ["里面还有 git 仓库（{name}）：没有推送的提交和改动会跟着没有。", { name: relative(own, path) }];
      else if (!project && kind.alone !== "sure") item.doubt = kind.alone && [ALONE[kind.id]];
      if (!project && !kind.alone) return;
      if (kind.id === "node" && !(await findsUpTo(project ?? parentOf(path), repository, LOCKS))) item.notes.push("没有找到锁文件（package-lock.json、pnpm-lock.yaml 等）：重新装到的版本可能和现在不一样。");
      if (kind.id === "venv" && !(await findsUpTo(parentOf(path), null, PYTHON_LISTS))) item.notes.push("旁边没有依赖清单（requirements.txt、pyproject.toml 等）：删了就查不到装过什么。");
    } else if (!project) return; // somebody's folder that happens to be called `build`
    if (item.doubt) return void unsure.push({ ...item, project });
    // what is in no project stands for itself
    const key = project ?? path;
    if (!projects.has(key)) projects.set(key, { ...place, path: key, alone: !project, name: nameIn(key, repository), items: [], size: 0, link: null });
    const p = projects.get(key);
    p.items.push(item);
    p.size += item.size;
  });
  for (const p of projects.values()) {
    p.items.sort((a, b) => b.size - a.size);
    if (!p.alone && (await gitOf(p.path)) === "file") p.link = worktrees.has(p.path) ? "worktree" : "linked";
  }

  const caches = (await find(cacheQuery())).filter((r) => r.size_on_disk >= SMALLEST)
    .map((r) => ({ path: r.path, size: r.size_on_disk, cache: cacheAt(r.path) }))
    .filter((r) => r.cache);

  // -------------------------------------------------- 4: when somebody last worked on it

  /** When a file in a folder last changed (ms), leaving out some folders in it; null: none has. */
  const newest = async (folder, without) => {
    const out = without.length ? `!<${without.join("|")}>` : "dm:>=1980";
    const r = await call("find", { syntax: "everything", query: out, path: folder, sort: "modified", limit: 1 });
    const at = Date.parse(r.results[0]?.modified);
    return Number.isNaN(at) ? null : Math.min(at, Date.now());
  };
  const changes = new Map();
  /** …leaving out what tools made, git's own data, and worktrees of it that lie in it. */
  const changed = (folder) => {
    if (!changes.has(folder)) {
      const made = sure.filter((i) => isInside(i.path, folder)).sort((a, b) => b.size - a.size);
      const skip = [...[...worktrees].filter((w) => isInside(w, folder)), ...made.map((i) => i.path)].slice(0, 80);
      changes.set(folder, newest(folder, ["wfn:.git", ...SPECIAL.map((n) => `wfn:${n}`), ...skip.map((s) => insideOf(s, folder))]));
    }
    return changes.get(folder);
  };
  /** Finds out for every project, the largest first, when its sources last changed (`changed`), and
   *  those of the repository it is a part of (`around`); for a folder in no project, when anything in it
   *  was last written. `f` hears of each. Only sums and dates change: call it once the list is shown. */
  const dates = async (f) => {
    let n = 0;
    const all = [...projects.values()].sort((a, b) => b.size - a.size);
    await each(all, async (p) => {
      p.changed = p.alone ? await newest(p.path, []) : await changed(p.path);
      p.around = p.repository && p.repository !== p.path ? await changed(p.repository) : null;
      step({ what: "dates", done: ++n, total: all.length });
      f(p);
    });
  };
  return { projects: [...projects.values()], unsure, caches, cut, dates };
}

/** `app`, or `mono/apps/web` for a part of a repository. */
const nameIn = (path, repository) => (repository && repository !== path ? `${nameOf(repository)}/${relative(path, repository).replaceAll("\\", "/")}` : nameOf(path));

/** When a project was last worked on, as far as can be told: its own sources, or those of the repository
 *  around it, whichever is later. null: not known (yet), so it never counts as old. */
export const lastWork = (p) => (p.changed == null ? null : Math.max(p.changed, p.around ?? 0));
