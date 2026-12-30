// Looks through a scan: asks the program once (ask.js), and puts what it answers together: which project a
// folder belongs to, what speaks against it, when somebody last worked there. All of it comes from names,
// places, sizes and times. It can't read a file, and the page says so.

import { AROUND, mayHoldProjects, nestedOf, QUESTION } from "./ask.js";
import { CACHES } from "./caches.js";
import { ALONE, DOUBTS, JUNK, KINDS, PYTHON_LISTS, SPECIAL, UNSURE } from "./kinds.js";
import { fits, isInside, isInstalled, isOuter, isSame, isTooHigh, nameOf, parentOf, separator, way } from "./paths.js";

/** Asks a question about a scan; `under`: about a folder of it only. The rows of each table, and `cut`: the
 *  tables that had more than the program keeps, so what isn't in them may be there all the same. */
async function ask(question, { tools, scan, under, signal }) {
  const { scan_id } = scan;
  const rows = Object.fromEntries(Object.keys(question.tables).map((name) => [name, []]));
  const cut = new Set();
  for (let next = { ...question, ...(under && { path: under }) }; next; ) {
    const a = await tools.call("survey", { scan_id, ...next }, { signal });
    for (const [name, t] of Object.entries(a.tables)) rows[name].push(...t.rows), t.cut && cut.add(name);
    next = a.next && { next: a.next };
  }
  return { rows, cut };
}

/** Rows by the one of `made` they lie in. */
const inEach = (rows) => Map.groupBy(rows, (r) => r.owner.made);
const time = (change) => (change?.modified ? Date.parse(change.modified) : null);
const later = (a, b) => ((time(b) ?? -1) > (time(a) ?? -1) ? b : a);
/** The project a folder is in; never the folder itself (CMake writes a *.sln into its own). */
const projectOf = ({ path, owner }) => {
  const above = owner.project === path ? owner.around : owner.project;
  return above && !isTooHigh(above) ? above : null;
};

/** @param o `tools`: sk.tools; `scan`: one of list_scans; `under`: a folder of it, null: all of it; `signal`
 *    stops it
 *  → `projects`: { path, name, repository, alone, link, items, size, and its dates (choose.js) }, `unsure`,
 *    `caches`; `cut`: which of these three don't have all there is, and whether some `dates` don't; or null */
export async function look({ tools, scan, under = null, signal }) {
  const { rows, cut } = await ask(QUESTION, { tools, scan, under, signal });
  const isCut = (...tables) => tables.some((name) => cut.has(name));
  const out = { projects: [], unsure: [], caches: [], cut: null };
  // the project or the repository may lie around the folder that is looked at: then it has no row, and is asked
  // for from the outermost on. (Without an answer its dates are not known, and the page says so.)
  let from = under;
  const has = new Set([...rows.projects, ...rows.repositories].map((r) => r.path));
  const missing = rows.made.flatMap((r) => [projectOf(r), r.owner.repository]).filter((path) => path && !has.has(path));
  if (under && missing.length) {
    const outermost = missing.reduce((a, b) => (isOuter(b, a) ? b : a));
    const more = await ask(AROUND, { tools, scan, under: outermost, signal }).catch(() => signal?.throwIfAborted());
    for (const [name, list] of Object.entries(more?.rows ?? {})) rows[name] = [...rows[name], ...list];
    if (more) from = outermost;
    for (const name of more?.cut ?? []) cut.add(name);
  }

  // ---------------------------------------------------------------- repositories, and their copies

  const inMain = Map.groupBy(rows.worktree, (r) => parentOf(parentOf(parentOf(r.path))));
  // (the main repository may lie further out still)
  const mains = new Set(rows.linked.map((r) => r.owner.main).filter((main) => main && from && main !== from && !isInside(main, from)));
  await Promise.all([...mains].map(async (main) => {
    const path = [main, ".git", "worktrees"].join(separator(main));
    inMain.set(main, await tools.call("list_children", { scan_id: scan.scan_id, path, limit: 500 }, { signal }).then((r) => r.items, () => (signal?.throwIfAborted(), [])));
  }));
  /** "worktree", or "linked" when it may as well be a submodule: only the main repository's list of
   *  worktrees tells them apart. (git adds a number to a name it has already.) */
  const linkOf = ({ path, owner }) => {
    const name = nameOf(path);
    const isIt = (t) => isSame(t.slice(0, name.length), name, path) && /^\d*$/.test(t.slice(name.length));
    return !owner.main || (inMain.get(owner.main) ?? []).some((r) => isIt(nameOf(r.path))) ? "worktree" : "linked";
  };
  const links = new Map(rows.linked.map((r) => [r.path, linkOf(r)]));
  const [worktrees, modules] = ["worktree", "linked"].map((is) => rows.linked.filter((r) => links.get(r.path) === is));
  /** The rows a project or repository consists of. The program counts what is linked apart from it: work in a
   *  submodule is work on it, that in another worktree isn't. */
  const partsOf = (row) => {
    const apart = worktrees.filter((w) => isInside(w.path, row.path));
    return [row, ...modules.filter((m) => isInside(m.path, row.path) && !apart.some((w) => isInside(m.path, w.path)))];
  };
  const lastIn = (parts, what) => parts.map((r) => r.measures[what].last_change).reduce(later);
  const isUnread = (parts) => parts.some((r) => r.measures.all.unread_folders > 0);

  // ---------------------------------------------------------------- what speaks against a folder

  const [guests, neighbours] = [inEach(rows.guest), inEach(rows.neighbour)];
  const nested = new Map(KINDS.filter((k) => k.nested).map((k) => [k, inEach(rows[nestedOf(k)])]));
  const isKnown = (items, name, path, dir) => items.some((n) => fits({ name, dir }, n, path));

  /** What else somebody has in it, but for what the tool itself puts there: only right below the folder, `js`
   *  further down is anybody's. */
  const guestIn = (kind, path) => {
    const own = (kind.fetched ?? []).map((n) => path + separator(path) + n);
    const isOwn = (at) => own.some((o) => at === o || isInside(at, o));
    const guest = guests.get(path)?.map((r) => r.path).find((at) => !isOwn(parentOf(at)));
    if (guest) return [DOUBTS.repository, { name: parentOf(guest) === path ? nameOf(guest) : way(parentOf(guest), path) }];
    if (!mayHoldProjects(kind)) return null;
    // (what lies in a folder that nothing but a tool makes is the tool's; its name may be in the path itself)
    const isTools = (at) => SPECIAL.some((n) => isSame(n, nameOf(at), at) && !path.split(separator(path)).some((part) => isSame(part, n, path)));
    const project = neighbours.get(path)?.find((r) => !isOwn(r.path) && !isTools(r.path));
    return project ? [DOUBTS.project, { name: nameOf(project.path) }] : null;
  };
  /** Whether that wasn't looked at to the end: then to have found nobody's says nothing. */
  const isUnchecked = (kind) => isCut("guest") || (isCut("neighbour") && mayHoldProjects(kind));

  const doubtsOf = (row, kind, proof, lacks, project) => {
    const { path } = row;
    const doubts = [];
    // (somebody works on it: a repository right there or in it, or a project in one with a tool next to it. That the
    // user's whole folder is one says nothing)
    const { program, repository: ours } = row.owner;
    const isOurs = () => ours && !isTooHigh(ours) && (program === project || program === ours || isInside(ours, program));
    if (kind.brought && program && program !== path && !isTooHigh(program) && !isOurs()) doubts.push([DOUBTS.program, { name: nameOf(program) }]);
    const [folders, files] = [row.inside, row.inside_except];
    if (kind.only && !lacks) {
      const mine = (nested.get(kind)?.get(path) ?? []).map((r) => nameOf(r.path));
      const others = (list, dir) => list.filter((n) => !isKnown([...kind.only, ...JUNK], n, path, dir) && !mine.includes(n));
      const extra = [...others(folders, true), ...others(files, false)];
      if (extra.length) doubts.push([DOUBTS.extra, { names: extra }]);
    }
    if (lacks) doubts.push([DOUBTS.lacks, { names: proof.beside }]);
    const yours = (kind.yours ?? []).filter((n) => files.some((name) => isSame(n, name, path)));
    if (yours.length) doubts.push([DOUBTS.yours, { names: yours }]);
    if ((kind.only || kind.yours) && (row.inside_more || row.inside_except_more)) doubts.push([DOUBTS.partial]);
    if (row.measures?.all.unread_folders || row.flags?.some((f) => f === "access_denied" || f === "error")) doubts.push([DOUBTS.unseen]);
    const guest = guestIn(kind, path);
    if (guest) doubts.push(guest);
    else if (isUnchecked(kind)) doubts.push([DOUBTS.unchecked]);
    if (kind.id === "venv" && !row.beside?.length) doubts.push([DOUBTS.list]);
    if (!project && kind.alone === "unsure") doubts.push([ALONE[kind.id]]);
    return doubts;
  };

  /** The kind, and by what it is known. */
  const kindOf = (row, lacks) => {
    const [id, at] = row.as.split(" ");
    const kind = KINDS.find((k) => k.id === id);
    const { beside, inside, some } = kind.proofs?.[at] ?? {};
    if (lacks) return { kind, proof: { beside } };
    if (!some) return { kind, proof: { ...(beside && { beside }), ...(inside && { inside }) } };
    const first = (r) => some.map((n) => [...r.inside.map((name) => ({ name, dir: true })), ...r.inside_except.map((name) => ({ name }))].find((i) => fits(i, n, r.path))).find(Boolean)?.name;
    const deeper = () => nested.get(kind)?.get(row.path)?.map((r) => `${nameOf(r.path)}/${first(r)}`)[0];
    const one = first(row) ?? deeper();
    return { kind, proof: { beside, ...(one && { inside: [one] }) } };
  };

  // ---------------------------------------------------------------- whose they are

  const [ofProject, ofRepository] = [rows.projects, rows.repositories].map((list) => new Map(list.map((r) => [r.path, r])));
  const projects = new Map();
  /** `app`, or `mono/apps/web` for a part of a repository. */
  const nameIn = (path, repository) => (repository && repository !== path ? `${nameOf(repository)}/${way(path, repository)}` : nameOf(path));

  const datesOf = (path, project, repository, row) => {
    const [mine, whole] = [ofProject.get(project), ofRepository.get(repository)].map((r) => r && partsOf(r));
    // the program had no answer for all of it (the dates of what a tool made say nothing of the sources), or
    // something in it could not be read: what changed there is not known
    const missing = isCut("linked") || (project !== null && !mine) || (Boolean(repository) && !whole);
    const last = mine ? lastIn(mine, "all") : project ? null : row.measures.all.last_change;
    const source = mine ? lastIn(mine, "source") : last;
    const there = whole && lastIn(whole, "all");
    const around = there && !isInside(there.path, path) ? time(there) : null; // (else it is one of the others)
    const blind = missing || isUnread([...(mine ?? [row]), ...(whole ?? [])]);
    const [at, changed] = [time(last), time(source)];
    return { last: at === null && around === null ? null : Math.max(at ?? 0, around ?? 0), changed, file: source?.path ?? null, made: at !== null && at !== changed ? at : null, around, blind, missing: missing && (isCut("linked", "projects", "repositories") ? "cut" : "failed") };
  };

  /** Puts what was recognised, or is doubtful, where it belongs. */
  const place = (row, { kind = null, proof, lacks = false, doubt }) => {
    const { path } = row;
    const project = projectOf(row);
    // (without a project: somebody's folder that happens to be called `build`, say)
    if (!project && !kind?.alone) return;
    const repository = project && row.owner.repository;
    const doubts = kind ? doubtsOf(row, kind, proof, lacks, project) : [doubt];
    const told = []; // what doesn't speak against it
    if (kind?.id === "node") {
      const [lock, from] = [row.owner.locked, project ?? parentOf(path)];
      const isUpTo = lock && (lock === from || (repository && isInside(from, lock) && (lock === repository || isInside(lock, repository))));
      if (!isUpTo) told.push(["没有找到锁文件（package-lock.json、pnpm-lock.yaml 等）：重新装到的版本可能和现在不一样。"]);
    }
    const at = row.location;
    const where = at ? { sync: at.synced_by ?? [], drive: at.drive ?? null, holds: at.holds_synced_folder_of ?? null } : null;
    if (where?.holds) doubts.push([DOUBTS.synced, { names: where.holds }]);
    const item = { path, size: row.size_on_disk, files: row.files, kind, proof, place: where, notes: [...doubts.slice(1), ...told] };
    if (doubts.length) return void out.unsure.push({ ...item, doubt: doubts[0], project });
    const key = project ?? path; // what is in no project stands for itself
    if (!projects.has(key)) projects.set(key, { path: key, repository, alone: !project, name: nameIn(key, repository), link: links.get(key) ?? null, items: [], size: 0, ...datesOf(key, project, repository, row) });
    const p = projects.get(key);
    p.items.push(item);
    p.size += item.size;
  };

  // (where installed programs live, only the path of the user's own folder tells: the program writes it as `~`)
  const free = (list) => list.filter((r) => !isInstalled(r.path));
  const seen = new Set();
  for (const r of free(rows.made)) seen.add(r.path), place(r, kindOf(r));
  for (const r of free(rows.lacking)) if (!seen.has(r.path)) seen.add(r.path), place(r, { ...kindOf(r, true), lacks: true });
  for (const r of free(rows.unsure)) if (!seen.has(r.path)) place(r, { doubt: [UNSURE[Object.keys(UNSURE).find((n) => isSame(n, nameOf(r.path), r.path))]] });
  out.projects = [...projects.values()];
  for (const p of out.projects) p.items.sort((a, b) => b.size - a.size);
  const less = { projects: isCut("made"), unsure: isCut("made", "lacking", "unsure"), caches: isCut("cache"), dates: out.projects.some((p) => p.missing === "cut") };
  if (Object.values(less).some(Boolean)) out.cut = less;
  out.caches = rows.cache.map((r) => ({ path: r.path, size: r.size_on_disk, cache: CACHES.find((c) => c.id === r.as) }));
  return out;
}
