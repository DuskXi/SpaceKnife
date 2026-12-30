// What the program is asked: one question about the whole scan (`survey`, docs/plugins.md, section 5.9),
// made from the rules in kinds.js and caches.js. The program finds, proves, sorts and adds up; look.js
// puts the rows of its answer into words.

import { CACHES } from "./caches.js";
import { KINDS, LOCKS, PROGRAM, PROJECT, PYTHON_LISTS, REPOSITORY, SOURCE, SPECIAL, UNSURE } from "./kinds.js";

/** Smaller folders are left out, and the page says so: thousands of them would hide the large ones. */
export const SMALLEST = 1 << 20;

const MADE = [...new Set([...KINDS.flatMap((k) => k.names), ...Object.keys(UNSURE)])];
/** The kinds that a folder in theirs can belong to, too: the set of such folders. */
const NESTED = KINDS.filter((k) => k.nested);
export const nestedOf = (kind) => `in_${kind.id}`;
/** A project right in a folder of this kind may be somebody's: not in dependencies, and where only so much
 *  belongs in it, anything else is told anyway. */
export const mayHoldProjects = (kind) => kind.common && !kind.only && !kind.deps;

/** Every way to know a folder, in the order of the rules: the first that fits counts. `as`: the kind, and
 *  which of its proofs it is. */
const waysTo = (kind) =>
  (kind.proofs ?? [{}]).flatMap(({ beside, inside, some }, i) => {
    const as = `${kind.id} ${i}`;
    const itself = kind.common && { has_none: SOURCE }; // (else it is a project, built right in its sources)
    const place = { as, name: kind.names, ...(beside && { beside_all: beside }), ...itself };
    return [
      { ...place, ...(inside && { has_all: inside }), ...(some && { has: some }) },
      ...(some && kind.nested ? [{ ...place, has_set: [nestedOf(kind)] }] : []),
      // whatever it is called; not what a rule of SpaceKnife's knows as a whole
      ...(kind.any && inside?.includes(kind.any) ? [{ as, has_all: inside, rule_none: ["clean"], ...itself }] : []),
    ];
  });
/** The tool's file lies next to it, but nothing of the tool's in it. */
const lacks = KINDS.flatMap((kind) =>
  (kind.proofs ?? []).flatMap(({ beside, some }, i) => (some ? [{ as: `${kind.id} ${i}`, name: kind.names, beside_all: beside, ...(kind.common && { has_none: SOURCE }) }] : [])),
);

/** What makes a folder a project, but may as well be written by a build: *.sln, *.csproj. */
const loose = PROJECT.filter((n) => !SOURCE.includes(n));
const shared = [...KINDS.filter((k) => k.common).flatMap((k) => k.names), ...Object.keys(UNSURE)];

// Not in what SpaceKnife's rules know as a whole: a program, a game, a cache. That something is called
// `build` says nothing about what lies in it. `left_out`: the rule for that name says that it is part of an
// installed program; `keep`: one of the user's own does.
const free = { not_in: ["ruled"], rule_none: ["left_out", "keep"], min_size: SMALLEST };

const sets = {
  ruled: { rule: ["clean"], name_none: MADE },
  made: { any: KINDS.flatMap(waysTo), ...free, outermost: true },
  lacking: { any: lacks, ...free, not_in: ["ruled", "made"] },
  unsure: { name: Object.keys(UNSURE), has_none: SOURCE, ...free, not_in: ["ruled", "made"] },
  // whose they are. What a tool made is no project itself: CMake writes a *.sln into its folder, Next.js a
  // package.json
  project: { any: [{ has: SOURCE }, { has: loose, has_none: ["CMakeCache.txt"] }], name_none: SPECIAL, not_in: ["made"] },
  // the same for a folder that would be its own project, `build` with an App.sln in it: the nearest around it
  around: { any: [{ has: SOURCE }, { has: loose, has_none: KINDS.flatMap((k) => k.any ?? []), name_none: shared }], name_none: SPECIAL, not_in: ["made"] },
  repository: { has: REPOSITORY, name_none: SPECIAL, not_in: ["made"] },
  locked: { has: LOCKS, name_none: SPECIAL, not_in: ["made"] },
  // (what a build made may well be a program)
  program: { any: PROGRAM.map((all) => ({ has_all: all })), name_none: MADE, not_in: ["made"] },
  // a worktree of git, or a submodule: its `.git` is a file; and the names of the worktrees that the main
  // repository knows
  linked: { has: [".git"], has_none: [".git/"], not_in: ["made"] },
  main: { has: [".git/"] },
  worktrees: { name: ["worktrees"], directly_in: ["control"] },
  worktree: { directly_in: ["worktrees"] },
  // never a sign of work on the sources
  control: { kind: "any", name: REPOSITORY },
  special: { name: SPECIAL, not_in: ["made"] },
  // what else somebody has in a folder that a tool made: a repository, or a project right in it, where that
  // says something (all that lies in dependencies is one)
  guest: { kind: "any", name: REPOSITORY, in: ["made"] },
  telling: { any: KINDS.filter(mayHoldProjects).flatMap(waysTo) },
  neighbour: { has: SOURCE.filter((n) => !REPOSITORY.includes(n)), directly_in: ["made"], in: ["telling"] },
  ...Object.fromEntries(NESTED.map((k) => [nestedOf(k), { has: k.nested.some, ...(k.nested.in && { name: k.nested.in }), directly_in: ["made"] }])),
  cache: { kind: "any", any: CACHES.map((c) => ({ as: c.id, ...(c.at ? { path: c.at } : { name: [c.file] }) })), min_size: SMALLEST, outermost: true },
};

const limit = 5000;
const all = { without: ["control", "linked"] };
const source = { without: [...all.without, "made", "lacking", "special"] };
/** The names in it: folders, and files. */
const names = { inside: ["*/"], inside_except: ["*/"] };
const owner = ["project", "around", "repository", "locked", "program"];
const tables = {
  made: { of: "made", owner, ...names, beside: PYTHON_LISTS, measures: { all: { without: ["control"] } }, limit },
  lacking: { of: "lacking", owning_none: "made", owner, ...names, limit },
  unsure: { of: "unsure", owning_none: "made", owner, limit },
  projects: { of: "project", owning: "made", measures: { all, source }, limit },
  repositories: { of: "repository", owning: "made", measures: { all }, limit },
  linked: { of: "linked", owner: ["main"], measures: { all, source }, limit },
  worktree: { of: "worktree", limit },
  guest: { of: "guest", owner: ["made"], limit },
  neighbour: { of: "neighbour", owner: ["made"], limit },
  ...Object.fromEntries(NESTED.map((k) => [nestedOf(k), { of: nestedOf(k), owner: ["made"], ...names, limit }])),
  cache: { of: "cache", limit },
};

export const QUESTION = { sets, tables };
/** What is around the folder that is looked at has no rows: these are asked for again, further up. */
export const AROUND = { sets, tables: Object.fromEntries(["projects", "repositories", "linked", "worktree"].map((name) => [name, tables[name]])) };
