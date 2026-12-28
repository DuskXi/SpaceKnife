// What is special about a folder, worked out from the program's own numbers before the model decides what
// to draw: nine folders built alike, half of it changed in two months, a disk that is nearly full. Each
// with its numbers and a way to show it. What any folder has (large ones and small ones) is no trait, so
// different data gets different charts. Costs no tokens but the few lines that are handed on, with the
// answer of the tool that looked at the folder (agent.js).

import { asker, source } from "./design.js";
import { percent } from "./charts.js";
import { size } from "./i18n.js";
import { flat, nameOf, samePath, within } from "./paths.js";

const MOST = 6;
/** Folders below it that are looked into for whether they are built alike. */
const LOOKED = 12;
/** So long the answer waits for it, in milliseconds. */
const PATIENCE = 5000;

const sum = (l, k = "size_on_disk") => l.reduce((n, x) => n + (x[k] ?? 0), 0);
/** (names are other people's words: they stand in quotes) */
const q = (name) => `'${String(name).slice(0, 200).replaceAll("'", "’")}'`;
const some = (names, n = 4) => `${names.slice(0, n).map(q).join(", ")}${names.length > n ? ", …" : ""}`;
const pattern = (name) => name.toLowerCase().replace(/\d+/g, "#");
const spread = (l) => (size(l.at(-1)) === size(l[0]) ? size(l[0]) : `${size(l.at(-1))} to ${size(l[0])}`);

/** Each looks for one thing: `{ weight, what, panels }`, `panels` of a design that show it (none: a sentence
 *  is enough), or null. `f`: the folder. */
const TRAITS = [
  // a single file, or a few of them, that are most of it
  function files(f) {
    const [one] = f.files;
    if (!one || !(f.count > 1)) return null;
    const five = f.files.slice(0, 5);
    if (one.size_on_disk >= 0.4 * f.all) return { weight: 0.5 + one.size_on_disk / f.all / 2, what: `one file, ${q(one.path)}, is ${percent(one.size_on_disk, f.all)} of it (${size(one.size_on_disk)})`, panels: [{ mark: "strip", data: [{ from: "total", path: one.path }], rest_of: f.path }] };
    if (f.count >= 20 && sum(five) >= 0.4 * f.all) return { weight: 0.4 + sum(five) / f.all / 2, what: `the 5 largest of ${f.count} files are ${percent(sum(five), f.all)} of it`, panels: [{ mark: "scatter", data: [{ from: "files", path: f.path }] }] };
    return null;
  },
  // one folder that is most of it
  function largest(f) {
    const [one, two] = f.kids;
    if (!one || one.kind !== "dir" || f.kids.length < 2 || one.size_on_disk < 0.55 * f.all) return null;
    return { weight: 0.35 + one.size_on_disk / f.all / 3, what: `${q(one.path)} alone is ${percent(one.size_on_disk, f.all)} of it, the next one (${q(nameOf(two.path))}) ${percent(two.size_on_disk, f.all)}`, panels: [{ mark: "strip", data: [{ from: "children", path: one.path }] }] };
  },
  // folders for years; folders that are built alike; folders that are called alike
  async function siblings(f, ask) {
    const dirs = f.kids.filter((x) => x.kind === "dir");
    if (dirs.length < 3) return null;
    const years = dirs.filter((x) => /^(?:19|20)\d\d$/.test(nameOf(x.path)));
    if (years.length >= 3 && sum(years) >= 0.5 * f.all) {
      const names = years.map((x) => nameOf(x.path)).sort();
      return { weight: 0.95, what: `one folder for each year, ${names[0]} to ${names.at(-1)}, ${spread(years.map((x) => x.size_on_disk))} each`, panels: [{ mark: "bars", data: [{ from: "children", path: f.path }], sort: "name" }] };
    }
    const inside = await Promise.all(dirs.slice(0, LOOKED).map(async (x) => ({ ...x, has: ((await ask("list_children", { path: x.path, limit: 100 })).items ?? []).filter((y) => y.kind === "dir").map((y) => nameOf(y.path).toLowerCase()) })));
    const often = new Map();
    for (const x of inside) for (const name of new Set(x.has)) often.set(name, (often.get(name) ?? 0) + 1);
    const shared = [...often].filter(([, n]) => n >= 3 && n >= 0.6 * inside.length).map(([name]) => name);
    const alike = inside.filter((x) => x.has.filter((name) => shared.includes(name)).length >= 2);
    if (alike.length >= 3 && sum(alike) >= 0.3 * f.all) return { weight: 1, what: `${alike.length} folders have the same folders in them (${some(shared)}): ${some(alike.map((x) => nameOf(x.path)))}, ${spread(alike.map((x) => x.size_on_disk))} each, together ${percent(sum(alike), f.all)} of it`, panels: [{ mark: "heat", data: [{ from: "children", path: f.path }], columns: "folders" }] };
    const names = new Map();
    for (const x of dirs) names.set(pattern(nameOf(x.path)), [...(names.get(pattern(nameOf(x.path))) ?? []), x]);
    const called = [...names].filter(([p, l]) => l.length >= 3 && p.includes("#")).map(([, l]) => l).sort((a, b) => sum(b) - sum(a))[0];
    if (called && sum(called) >= 0.3 * f.all) return { weight: 0.7, what: `${called.length} folders are called alike (${some(called.map((x) => nameOf(x.path)), 3)}), ${spread(called.map((x) => x.size_on_disk))} each, together ${percent(sum(called), f.all)} of it`, panels: [{ mark: "strip", data: [{ from: "total", name: called[0].path.split(/[\\/]/).at(-1).replace(/\d+/g, "*"), paths: called.slice(0, 30).map((x) => x.path) }], rest_of: f.path }] };
    return null;
  },
  // when it came to be
  async function months(f, ask) {
    if (f.files[0]?.size_on_disk >= 0.4 * f.all) return null; // (that says when one file was changed)
    const { rows } = await source({ from: "months", path: f.path }, ask, { mark: "histogram", measure: "size", scan_id: f.scan_id, now: f.now });
    const values = rows.map((r) => r.value);
    const lately = values.slice(-3);
    const mean = lately.reduce((n, v) => n + v, 0) / 3;
    // (the month that is on has only begun)
    const steady = [values.at(-2), values.at(-3)];
    if (mean * 3 >= 0.5 * f.all && Math.min(...steady) >= 0.05 * f.all && Math.max(...steady) <= 1.6 * Math.min(...steady)) return { weight: 0.9, what: `it piles up evenly: ${size(Math.min(...steady))} to ${size(Math.max(...steady))} a month lately, ${percent(mean * 3, f.all)} of it is from the last 3 months`, panels: [{ mark: "area", data: [{ from: "months", path: f.path }], running: true }] };
    const windows = values.map((_, i) => values.slice(i, i + 2).reduce((n, v) => n + v, 0));
    const best = windows.indexOf(Math.max(...windows));
    if (windows[best] < 0.4 * f.all) return null;
    return { weight: 0.45 + windows[best] / f.all / 2, what: `${percent(windows[best], f.all)} of it was last changed within two months, from ${rows[best].name}`, panels: [{ mark: "calendar", data: [{ from: "months", path: f.path }] }] };
  },
  // how old
  async function age(f, ask) {
    if (f.files[0]?.size_on_disk >= 0.4 * f.all) return null;
    const old = (await ask("find", { path: f.path, query: "m>180d", limit: 1 })).matching_size_on_disk ?? 0;
    if (old >= 0.8 * f.all) return { weight: 0.35 + old / f.all / 4, what: `${percent(old, f.all)} of it has not been changed for half a year`, panels: [{ mark: "histogram", data: [{ from: "ages", path: f.path }] }] };
    if (old <= 0.08 * f.all) return { weight: 0.4, what: `nearly all of it was changed within half a year, only ${percent(old, f.all)} not`, panels: [{ mark: "histogram", data: [{ from: "ages", path: f.path }] }] };
    return null;
  },
  // very many files that take next to nothing
  function many(f) {
    const one = f.kids.filter((x) => x.kind === "dir" && x.files >= 5000 && x.files >= 0.5 * f.count && x.size_on_disk <= 0.1 * f.all)[0];
    return one ? { weight: 0.75, what: `${q(one.path)} has ${percent(one.files, f.count)} of the files (${one.files}) and ${percent(one.size_on_disk, f.all)} of the space`, panels: [{ mark: "bars", data: [{ from: "children", path: f.path }], measure: "files" }, { mark: "bars", data: [{ from: "children", path: f.path }] }] } : null;
  },
  // of what kinds
  function kinds(f) {
    const l = f.classes.filter((x) => x.size_on_disk >= 0.12 * f.all);
    if (!l.length || sum(l) < 0.9 * f.all || l.length > 3) return null;
    const said = l.map((x) => `${q(x.class)} ${percent(x.size_on_disk, f.all)}`).join(", ");
    return l.length === 1 ? { weight: 0.3, what: `almost all of it is of one kind: ${said}`, panels: [] } : { weight: 0.55, what: `only ${l.length} kinds of files matter: ${said}`, panels: [f.kids.filter((x) => x.kind === "dir").length > 1 ? { mark: "flow", data: [{ from: "children", path: f.path }] } : { mark: "strip", data: [{ from: "kinds", path: f.path }] }] };
  },
  // the drive is nearly full
  async function drive(f, ask) {
    const { drives = [] } = await ask("list_drives", {});
    const on = drives.filter((d) => d.total > 0 && (samePath(f.path, d.path) || within(f.path, d.path))).sort((a, b) => b.path.length - a.path.length)[0];
    if (!on || !(on.free <= 0.12 * on.total)) return null;
    return { weight: 1 - on.free / on.total, what: `the drive ${q(on.path)} is nearly full: ${size(on.free)} of ${size(on.total)} are free`, panels: [{ mark: "drive", data: [{ from: "cleanup", path: f.path }] }] };
  },
  // much of it SpaceKnife knows how to clean
  async function cleanup(f, ask) {
    const said = await ask("cleanup_candidates", { path: f.path, limit: 200 });
    const own = (said.candidates ?? []).filter((x) => !x.from_extension_pack);
    if (!own.length || sum(own) < 0.12 * f.all) return null;
    return { weight: 0.45 + Math.min(1, sum(own) / f.all) / 2, what: `SpaceKnife knows ${percent(sum(own), f.all)} of it (${size(sum(own))}) as something that is cleaned up at times: ${some([...new Set(own.map((x) => x.what))], 3)}`, panels: [{ mark: "waterfall", data: [{ from: "total", path: f.path }, { from: "cleanup", path: f.path }] }] };
  },
  // there is an earlier look at it
  async function before(f, ask) {
    const { scans = [] } = await ask("list_scans", {});
    const mine = scans.find((s) => s.scan_id === f.scan_id)?.roots ?? [];
    const same = (roots) => Array.isArray(roots) && roots.length === mine.length && roots.every((r) => mine.some((x) => samePath(r, x)));
    const other = scans.find((s) => s.scan_id !== f.scan_id && s.state !== "running" && same(s.roots));
    if (other) {
      const was = (await ask("describe", { scan_id: other.scan_id, path: f.path, top: 1 })).size_on_disk;
      const more = f.all - was;
      if (Math.abs(more) >= 0.05 * Math.max(was, f.all)) return { weight: 0.98, what: `${size(Math.abs(more))} ${more > 0 ? "more" : "less"} than in the other open scan ${other.scan_id}`, panels: [{ mark: "waterfall", data: [{ from: "changes", path: f.path, older_scan_id: other.scan_id }] }] };
      return null;
    }
    if (!mine.some((r) => samePath(r, f.path))) return null;
    const { snapshots = [] } = await sk.tools.call("list_snapshots", {}, { signal: f.signal });
    const last = snapshots.filter((s) => same(s.roots) && Math.abs(f.all - s.size_on_disk) >= 0.05 * f.all).sort((a, b) => String(b.saved).localeCompare(String(a.saved)))[0];
    return last ? { weight: 0.65, what: `${size(Math.abs(f.all - last.size_on_disk))} ${f.all > last.size_on_disk ? "more" : "less"} than in the snapshot of ${String(last.saved).slice(0, 10)}: open_snapshot it, and changes shows what`, panels: [] } : null;
  },
];

/**
 * What stands out in a folder: up to six lines, what is most special first, `[]` when nothing is.
 * @param path without it, the whole scan
 */
export async function standsOut(scan_id, path, { signal, now = Date.now() / 1000, patience = PATIENCE, total = null } = {}) {
  const ask = asker(scan_id, signal, 90, total);
  const about = await ask("describe", { ...(path && { path }), top: 100 });
  if (about.kind !== "dir" || !(about.size_on_disk > 0) || !(about.files > 1)) return [];
  const { items = [] } = await ask("list_children", { path: about.path, limit: 500 });
  const f = { scan_id, path: about.path, now, all: about.size_on_disk, count: about.files, signal, kids: [...items].sort((a, b) => b.size_on_disk - a.size_on_disk), files: about.largest_files ?? [], classes: about.by_class ?? [] };
  const found = [];
  // (what can't be told, for want of a permission or of time, is not told)
  const all = Promise.all(TRAITS.map(async (t) => {
    const x = await Promise.resolve().then(() => t(f, ask)).catch(() => null);
    if (x) found.push({ name: t.name, ...x });
  }));
  await Promise.race([all, new Promise((r) => setTimeout(r, patience))]);
  signal?.throwIfAborted();
  return found.sort((a, b) => b.weight - a.weight).slice(0, MOST);
}

/** Those as the model reads them. */
export const inWords = (found) => found.map((x) => ({ found: x.what, ...(x.panels.length === 1 ? { panel: x.panels[0] } : x.panels.length && { panels: x.panels }) }));

/** Which folder the answer of a tool is about, if it is one that was looked at: `{ scan_id, path? }`. */
export function lookedAt(name, args, said) {
  const scan_id = said?.scan_id ?? args.scan_id;
  if (name === "scan" || name === "scan_status") return said?.state === "done" && scan_id ? { scan_id, path: said.roots?.length === 1 ? said.roots[0] : undefined } : null;
  if (!scan_id) return null;
  if (name === "list_children" && !args.offset) return { scan_id, path: said?.folder?.path ?? args.path };
  if (name === "describe" && said?.kind === "dir") return { scan_id, path: said.path };
  return null;
}
export const placeKey = (x) => `${x.scan_id} ${x.path ? flat(x.path) : ""}`;
