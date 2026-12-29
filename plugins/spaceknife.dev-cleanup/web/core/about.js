// What there is to say about one project beyond the list: how much of it is made, what it is built with,
// how it is made again. Asked only for a project the user looks at: it takes a few questions.

import { REPOSITORY } from "./kinds.js";
import { fits, isInside, isSame, parentOf } from "./paths.js";
import { EXACT, LISTS, LOCKED, pythonIn, redoOf } from "./redo.js";

const CONTROL = { ".git": "git", ".hg": "Mercurial", ".svn": "Subversion", ".jj": "Jujutsu" };
/** What CMake made files for, by what lies in its folder. */
const GENERATORS = [["build.ninja", "Ninja"], ["Makefile", "make"], ["*.sln", "Visual Studio"], ["*.slnx", "Visual Studio"], ["*.xcodeproj/", "Xcode"]];
const LARGEST = 4;
const FOLDERS = 8; // of a project, whose insides are looked at

/** Answers questions about the projects of `out` (look.js). It has its own way to ask: it goes on when the
 *  search was stopped, until `ended`. */
export function aboutProjects({ tools, scan, out, ended }) {
  const call = (name, args) => tools.call(name, { scan_id: scan.scan_id, ...args }, { signal: ended });
  /** What can't be looked at (deleted meanwhile, say) is left out. */
  const tried = (work, instead) => work().catch((e) => (ended?.aborted ? Promise.reject(e) : instead));
  const lists = new Map();
  /** What is directly in a folder; of very many the first by name. Each is asked for once. */
  const itemsIn = (path) => {
    if (!lists.has(path)) lists.set(path, tried(() => call("list_children", { path, sort: "name", limit: 500 }).then((r) => r.items), []));
    return lists.get(path);
  };
  const isIt = (i, name, path) => fits({ name: i.name, dir: i.kind === "dir" }, name, path);
  const has = async (path, name) => (await itemsIn(path)).some((i) => isIt(i, name, path));
  /** The names of the files in a folder that are called like one of some names. */
  const namesIn = async (path, names) => (await itemsIn(path)).filter((i) => i.kind !== "dir" && names.some((n) => isIt(i, n, path))).map((i) => i.name);
  /** The path of a folder in another; null: there is none. */
  const inside = async (path, name) => (await itemsIn(path)).find((i) => i.kind === "dir" && isSame(i.name, name, path))?.path ?? null;
  const first = async (path, name) => (await namesIn(path, [name]))[0] ?? null;

  const sizeOf = async (path) => {
    const beside = scan.roots.includes(path) ? [] : await itemsIn(parentOf(path));
    const it = beside.find((i) => i.path === path) ?? (await tried(() => call("describe", { path, top: 0 }), null));
    return it?.size_on_disk ?? null;
  };

  /** What takes the most in a folder: [{ name, path, size }], largest first. */
  const largestIn = async (path) => {
    const r = await tried(() => call("list_children", { path, sort: "size", limit: LARGEST }), null);
    return (r?.items ?? []).filter((i) => i.size_on_disk > 0).map((i) => ({ name: i.name, path: i.path, size: i.size_on_disk }));
  };

  const pythonOf = async ({ kind, path }) => {
    if (!["venv", "pycache"].includes(kind.id)) return null;
    // (looked for where it mostly is: a search would go through the whole scan)
    const at = [path];
    if (kind.id === "venv") {
      const lib = await inside(path, "lib");
      const packages = lib && ((await inside(lib, "site-packages")) ?? null);
      const pip = packages && (await inside(packages, "pip"));
      at.splice(0, 1, lib, packages && (await inside(packages, "__pycache__")), pip && (await inside(pip, "__pycache__")));
    }
    for (const folder of at) for (const i of folder ? await itemsIn(folder) : []) if (pythonIn(i.name)) return pythonIn(i.name);
    return null;
  };

  /** What is known of one folder: `redo` (redo.js), `largest`, `python`, `target` (.NET), `generator`. */
  const folder = async (item, project, up) => {
    const { kind, path } = item;
    const facts = { redo: await redoOf(item, project, { has, up, first }), largest: await largestIn(path), python: await pythonOf(item) };
    if (kind.id === "cmake") for (const [name, generator] of GENERATORS) if (!facts.generator && (await has(path, name))) facts.generator = generator;
    if (kind.id === "dotnet") {
      const built = (await itemsIn(path)).filter((i) => /^(debug|release)$/i.test(i.name));
      const inside = await Promise.all(built.map((b) => itemsIn(b.path)));
      facts.targets = [...new Set(inside.flat().map((i) => i.name))].filter((n) => /^net[\d.]+(-[\w.]+)?$|^net(standard|coreapp)[\d.]+$/i.test(n));
    }
    return facts;
  };

  const ask = async (p) => {
    const root = p.alone ? null : p.path;
    const up = [];
    for (let at = root; at; at = !p.repository || at === p.repository ? null : parentOf(at)) up.push(at);
    const control = p.repository ? await itemsIn(p.repository) : [];
    const made = out.projects.flatMap((o) => o.items).filter((i) => i.path === p.path || isInside(i.path, p.path));
    const doubtful = out.unsure.filter((i) => isInside(i.path, p.path) && !made.some((m) => isInside(i.path, m.path)));
    const sum = (items) => items.reduce((n, i) => n + i.size, 0);
    const all = await sizeOf(p.path);
    const history = sum((root ? await itemsIn(root) : []).filter((i) => REPOSITORY.includes(i.name)).map((i) => ({ size: i.size_on_disk })));
    const facts = {
      control: CONTROL[REPOSITORY.find((n) => control.some((i) => i.name === n))] ?? null,
      lists: root ? await namesIn(root, LISTS) : [],
      exact: [], // [{ name, path of the folder }]
      locked: p.items.some((i) => LOCKED.includes(i.kind.id)), // whether there is a point in asking for those
      parts: all === null ? null : { made: sum(made), doubtful: sum(doubtful), history, rest: Math.max(0, all - sum(made) - sum(doubtful) - history) },
      folders: new Map(),
    };
    for (const path of up) for (const name of await namesIn(path, EXACT)) facts.exact.push({ name, path });
    await Promise.all(p.items.slice(0, FOLDERS).map(async (i) => facts.folders.set(i.path, await folder(i, root ?? i.path, up))));
    return facts;
  };

  const known = new Map();
  return (p) => {
    // (a project that got more folders meanwhile is asked about again)
    const key = `${p.path}\n${p.items.length}`;
    if (!known.has(key)) known.set(key, ask(p).catch((e) => (known.delete(key), Promise.reject(e))));
    return known.get(key);
  };
}
