// Charts a model designs itself: it describes them (`designTool`), as in a very small Vega-Lite, and
// never draws. Which numbers there are, it only says by where they come from: the plugin asks the
// program for them (`design`), sorts, adds up and groups them as it was told, and ui/design.js draws
// the result. What is the model's own in it is said on the chart: its names, its groups, its estimates.
//
// What is added up is counted once: every row knows the places it is made of (`parts`), the same place
// or one inside another never goes into a sum twice, and what is taken away must lie in what it is
// taken from. Where that can't be told, nothing is drawn.
//
//   { kind: "design", title, scan, panels, words, missed? }
//     words: every text in it that the model wrote (doubt.js reads them)
//     missed: how many panels could not be drawn, and were not made up for later
//     off: what its titles say that isn't so (claims.js), in words for the user
//   panel: { mark, title, measure, axis?, from, rows, total?, rest?, free?, undrawn?, columns?, kinds?, cut?, grouped, estimated }
//     measure: "size", "files" or "change"; axis: "time", "span" (ages) or "bins" (sizes); from: where the rows are from
//     total: of the whole, where there is one; rest: { value }, what the rows leave of it
//     base: where the bars of a waterfall begin, when that isn't zero
//     color: "kinds" or "ages", what the rows are coloured by (kind, age); levels: of flame and polar
//     free: { value }, of a drive; undrawn: how much is in no row and no `rest`
//     cut: { shown, of }: rows that were left out and are in no `rest`
//     columns: names; kinds: the class of each column or in use, for its colour; cols: what each column is, as `of`
//     rows: { name, named?, path?, query?, scan?, value, at?, of?, id?, kind?, note?, est?, on?, say?, group?,
//             members?, count?, cells?, stand?, away?, known?, from?, end?, was?, now?, free?, total?, level?, branch?, files? }
//       named: the name is the model's; members: [{ path, value }], what a group is made of, largest
//       first, of `count`; at: when it was last changed, in seconds; est: the model's estimate, which
//       is in no sum; on: to stand out; say: a note at it; cells: one number for each column; away: what
//       could be cleaned up, in a drive; known: SpaceKnife's own rules say so; pack: this extension pack does;
//       else it is only the model's idea
//       of: what a row that is no place stands for: { in?, query?, class?, after?, before?, min?, max? }, of
//       the folder `in`, or the whole scan, what fits it all; times in seconds, sizes in bytes

import { monthsOf } from "./survey.js";
import { madeFrom, parse, steps, work, written as writtenOut } from "./calc.js";
import { closed, compared, isUnseen, missingSays, unevenly, unevenSays, unreadIn, unseenError } from "./seen.js";
import { size, t, units } from "./i18n.js";
import { near, numbersOf, plainly } from "./numbers.js";
import { flat, nameOf as lastOf, onWindows, samePath, within } from "./paths.js";
import { drivesOf, LEVELS, levelsOf, whereChanged } from "./forms.js";
import { untrue, withoutTrueCounts, withoutTrueHalves } from "./claims.js";
import { inside, percent, signed, CLASS_NAMES, SPAN_NAMES, AGES } from "./charts.js";
import { isGone } from "./gone.js";
import { isLost, lookFor } from "./lost.js";
import { empty, notesOf } from "./mend.js";
import { DESIGN, designOnly, designTool, LOOSE, MARKS, readDesign } from "./reading.js";

export { DESIGN, designOnly, designTool };
/** How a chart is drawn, as it is kept with a conversation ("capacity" is called drive now). */
const DRAWN = [...MARKS.filter((x) => x !== "drive"), "capacity"];
/** How many questions are on their way to the program at a time. */
const AT_ONCE = 4;
/** Limits of one chart: what a narrow panel can hold, and what the program is asked for it. */
const MOST = { panels: 12, sources: 12, groups: 12, rows: 24, dots: 300, asks: 60, text: 90 };
/** How many places of a group are kept, to be seen and checked. */
const KEPT = 100;
/** How many folders are looked into for one table, and how many columns there is room for. */
const LOOKED = 40;
const COLUMNS = 6;
/** Where one size of files ends and the next begins. */
const binEdges = () => [2, 3].flatMap((power) => [1, 10, 100].map((n) => n * units.base ** power)); // MB, then GB
const STEP_NAMES = [() => t("不到 1 MB"), () => "1–10 MB", () => "10–100 MB", () => "100 MB–1 GB", () => "1–10 GB", () => "10–100 GB", () => t("100 GB 以上")];

/** A list; some models write one as a text that holds it. */
function list(v) {
  if (typeof v === "string" && /^\s*[[{]/.test(v) && v.length < 100_000) {
    try {
      return list(JSON.parse(v));
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
}
const words = (v, most = MOST.text) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, most) : "");
const sum = (rows, k = "value") => rows.reduce((n, r) => n + (r[k] ?? 0), 0);

/** Whether a name fits a pattern with `*` and `?`, in time that grows only with their lengths. */
export function fits(name, pattern) {
  let [i, j, star, from] = [0, 0, -1, 0];
  while (i < name.length) {
    if (j < pattern.length && (pattern[j] === "?" || pattern[j] === name[i])) (i++, j++);
    else if (pattern[j] === "*") [star, from, j] = [j, i, j + 1];
    else if (star >= 0) [j, i] = [star + 1, ++from];
    else return false;
  }
  while (pattern[j] === "*") j++;
  return j === pattern.length;
}

/** Whether a row belongs to what a group matches: a path or what is in it; the row's name, or a folder
 *  on its way. */
function belongs(row, match) {
  if (!row.path) return row.name === match;
  const win = onWindows(row.path);
  if (/^(?:[A-Za-z]:|\\\\|~|\/)/.test(match)) return samePath(row.path, match) || within(row.path, match);
  const same = (x) => (win ? x.toLowerCase() : x);
  const parts = row.path.split(win ? /[\\/]+/ : /\/+/).filter(Boolean);
  return match.length <= 100 && parts.some((x) => fits(same(x), same(match)));
}

// ------------------------------------------------------------------ the numbers

/** Asks the program, a few calls at a time and not without end. */
export function asker(scan_id, signal, asks = MOST.asks, total = null) {
  let left = asks;
  const said = new Map();
  const waiting = [];
  let busy = 0;
  const call = async (name, args) => {
    if (busy >= AT_ONCE) await new Promise((go) => waiting.push(go));
    else busy++;
    try {
      signal?.throwIfAborted();
      return await sk.tools.call(name, ["list_drives", "list_scans"].includes(name) ? {} : name === "compare_folders" ? args : { scan_id, ...args }, { signal }).catch(async (e) => {
        // (another scan, one that the arguments name: that part is wrong, the rest goes on)
        if (isGone(e) && args.scan_id !== undefined && args.scan_id !== scan_id) {
          const { scans = [] } = await sk.tools.call("list_scans", {}, { signal }).catch(() => ({}));
          throw new Error(`${JSON.stringify(args.scan_id)} is not the scan_id of an open scan${scans.length ? `; these are open: ${scans.slice(0, 8).map((x) => `${x.scan_id} of ${JSON.stringify(x.roots ?? [])}`).join(", ")}` : ""}`);
        }
        // (not a matter of one row: the whole scan is closed)
        if (isGone(e)) e.gone = true;
        throw e;
      });
    } finally {
      // (its place goes to the next one)
      if (waiting.length) waiting.shift()();
      else busy--;
    }
  };
  return (name, args) => {
    const key = JSON.stringify([name, args]);
    if (!said.has(key)) {
      if (left-- <= 0) throw new Error("this needs too many lookups: fewer rows, columns or steps of time");
      if (total && total.left-- <= 0) throw Object.assign(new Error("SpaceKnife was asked as often as it may be for one answer: go on with what you have"), { spent: true });
      said.set(key, call(name, args));
    }
    return said.get(key);
  };
}

/** `f` of rising `points`, where it can only rise too, with few questions: where two ends are alike, so is
 *  all between them. */
async function rising(points, f) {
  const out = new Array(points.length);
  const fill = async (a, b) => {
    if (b - a < 2) return;
    if (out[a] === out[b]) return void out.fill(out[a], a + 1, b);
    const mid = (a + b) >> 1;
    out[mid] = await f(points[mid]);
    await Promise.all([fill(a, mid), fill(mid, b)]);
  };
  const last = points.length - 1;
  [out[0], out[last]] = await Promise.all([f(points[0]), f(points[last])]);
  await fill(0, last);
  return out;
}

async function each(items, f, at_once = 4) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(at_once, items.length) }, async () => {
    for (let i; (i = next++) < items.length; ) out[i] = await f(items[i], i);
  }));
  return out;
}

const seconds = (text) => {
  const n = Date.parse(text ?? "");
  return Number.isFinite(n) ? n / 1000 : null;
};

/** The folders around a path, and itself. */
function* upwards(path) {
  const win = onWindows(path);
  for (let p = flat(path, win); p; ) {
    yield p;
    const cut = Math.max(p.lastIndexOf(win ? "\\" : "/"), 0);
    if (!cut) {
      if (!win && p.startsWith("/") && p !== "/") yield "/";
      return;
    }
    p = p.slice(0, cut);
  }
}

const folded = (path) => /^~(?:[\\/]|$)/.test(path);

/** The program writes the user's own folder as `~`, so a path alone doesn't tell that `~\Downloads` lies
 *  in `C:\Users`. Where both kinds stand side by side it is looked up which folder `~` is in: among the
 *  usual ones, the top of the scan, and those at hand. Then the places get their `full` path, to be compared by.
 *  Resolves with whether everything can be told apart. */
export async function whereHomeIs(places, ask) {
  const plain = places.filter((x) => !folded(x.path)).map((x) => x.path);
  if (!plain.length || plain.length === places.length) return true;
  // (one looks for it and all wait; when that breaks off, the next one looks again)
  ask.looks ??= lookForHome(plain, ask).catch((e) => {
    ask.looks = null;
    throw e;
  });
  const home = await ask.looks;
  if (!home) return false;
  const sep = onWindows(home) ? "\\" : "/";
  for (const x of places) if (folded(x.path)) x.full = `${home.endsWith(sep) ? home : home + sep}${x.path}`;
  return true;
}
async function lookForHome(plain, ask) {
  const win = onWindows(plain[0]);
  const usual = win ? plain.map((p) => `${p.slice(0, 2)}\\Users`) : ["/home", "/Users", "/var/home", "/"]; // (/var/home: Fedora's immutable editions)
  const top = (await ask("describe", { top: 1 })).path;
  for (const path of [...new Set([...usual, top, ...plain])].filter((p) => p && !folded(p)).slice(0, 7)) {
    const said = await ask("list_children", { path, limit: 500 }).catch((e) => {
      if (e?.name === "AbortError" || e?.gone || e?.spent) throw e;
      return null; // (not in this scan)
    });
    if (said?.items?.some((i) => i.path === "~")) return said.folder?.path ?? path;
  }
  return null;
}
/** The path a place is compared by. */
const real = (x) => x.full ?? x.path;
const holds = (outer, x) => samePath(real(x), real(outer)) || within(real(x), real(outer));

/** Of things with a `path`, those that are not there already, nor inside another of them. */
export function once(items) {
  const all = new Set(items.map((x) => flat(real(x))));
  const seen = new Set();
  return items.filter((x) => {
    const [me, ...around] = upwards(real(x));
    if (seen.has(me) || around.some((p) => all.has(p))) return false;
    seen.add(me);
    return true;
  });
}

/** Whether everything a filter found is in the answer. (A folder all of whose files fit is one entry: they
 *  can't be counted against the files.) */
export const listed = (said) => (typeof said.more === "boolean" ? !said.more : (said.matching_files ?? 0) <= (said.results ?? []).length);

/** What could be cleaned up, by who says so: `[null, SpaceKnife's own], [extension pack, its], …` */
const bySayer = (rows) => [null, ...new Set(rows.map((r) => r.pack).filter(Boolean))].map((pack) => [pack, rows.filter((r) => (r.pack ?? null) === pack)]).filter(([, some]) => some.length);
const packSays = (name) => t("扩展包「{name}」说能清理的", { name });
/** What is said at a row that has some of theirs in it, among others. */
const packNote = (rows) => {
  const packs = [...new Set(rows.map((r) => r.pack).filter(Boolean))];
  return packs.length ? { note: t("里面有扩展包「{names}」说的，SpaceKnife 不认得", { names: packs.join(t("、")) }) } : {};
};

/** Whether filters that match more files than are listed share none: looked for together, they come to
 *  as much as one by one. Only for masks for names in the same place, of which a file has to fit just one. */
async function noneTwice(rows, got, ask, measure) {
  const queries = rows.map((r) => r.query ?? "");
  const masks = queries.every((q) => q && q.split(";").every((x) => /^\s*[^\s\\:|<>=][^\\:|<>=]*$/.test(x) && !/^\s*[mca]\s*$/i.test(x)));
  const under = new Set(got.map((g) => flat(g.under ?? "")));
  if (!masks || under.size !== 1 || rows.some((r) => r.group)) return false;
  const all = await ask("find", { path: got[0].under, query: queries.join(";"), limit: 1 });
  return (measure === "files" ? all.matching_files : all.matching_size_on_disk) === sum(rows) && all.matching_files === sum(rows, "count");
}

/** When the newest of several places was changed, in seconds. */
const newest = (said) => Math.max(0, ...said.map((x) => seconds(x.modified) ?? 0)) || undefined;

/** Whether the rows can be added up: made of places, none of which is in two of them. */
function apart(rows) {
  const parts = rows.flatMap((r) => r.parts ?? []);
  return rows.every((r) => r.parts) && once(parts).length === parts.length;
}

/** Which place of one row lies in one of another, in words; "" when that can't be said. */
function overlap(rows) {
  const parts = rows.flatMap((r) => (r.parts ?? []).map((x) => ({ ...x, r })));
  for (const x of parts) for (const y of parts) if (x !== y && (samePath(real(x), real(y)) ? parts.indexOf(x) > parts.indexOf(y) : within(real(x), real(y)))) return `: ${JSON.stringify(x.path)} in ${JSON.stringify(x.r.name)} is ${samePath(real(x), real(y)) ? "also" : `inside ${JSON.stringify(y.path)}`} in ${JSON.stringify(y.r.name)}`;
  return "";
}

/** One source → `{ rows, total, axis?, under, more? }`; `total`: of the whole, also of what is not in
 *  `rows`; `more`: there are more than were asked for. */
export async function source(d, ask, { mark, measure, scan_id, now, known, signal, total }) {
  const path = words(d.path, 4096) || undefined;
  const query = words(d.query, 1000);
  const name = words(d.name, 60);
  const files = measure === "files";
  const worth = (i) => {
    if (!files) return i.size_on_disk ?? 0;
    if (i.files === undefined && i.kind !== "file") throw new Error(`SpaceKnife doesn't say how many files there are in what ${d.from} gives: use size`);
    return i.files ?? 1;
  };
  const row = (under, value = worth) => (i) => ({ name: inside(i.path ?? i.name, under), path: i.path, scan: scan_id, value: value(i), at: seconds(i.modified), ...(i.kind === "dir" && { files: i.files ?? 0 }), parts: [{ path: i.path, value: value(i) }] });
  // (what the scan couldn't read isn't empty: no row says so)
  const open_ = (said) => {
    const why = closed(said);
    if (why) throw unseenError({ why, path: said.path });
    return said;
  };
  const folder = async () => {
    const said = open_(await ask("describe", { path, top: 100 }));
    if (said.kind !== "dir") throw new Error(`${said.path} is not a folder`);
    return said;
  };
  // (what a filter finds are files)
  const single = (i) => (files ? (i.files ?? 1) : (i.size_on_disk ?? 0));
  const matching = async (...more) => {
    const said = await ask("find", { path, query: [query, ...more].filter(Boolean).join(";"), limit: 1 });
    return (files ? said.matching_files : said.matching_size_on_disk) ?? 0;
  };
  const older = (minutes) => matching(`m>${minutes}min`);
  if (d.from === "children") {
    const said = await ask("list_children", { path, limit: 500 });
    const unseen = unreadIn(said.items);
    return { rows: (said.items ?? []).filter((i) => i.size_on_disk || !closed(i)).map(row(said.folder?.path)), total: files ? (said.folder?.files ?? 0) : (said.folder?.size_on_disk ?? 0), under: said.folder?.path, count: said.total - unseen.length, unseen };
  }
  if (d.from === "files") {
    const said = await folder();
    return { rows: (said.largest_files ?? []).map(row(said.path)), total: files ? said.files : said.size_on_disk, under: said.path, count: said.files };
  }
  if (d.from === "matches") {
    if (!query) throw new Error("matches needs a query");
    const said = await ask("find", { path, query, limit: 500 });
    return { rows: (said.results ?? []).map(row(said.under, single)), total: files ? said.matching_files : said.matching_size_on_disk, under: said.under, count: listed(said) ? (said.results ?? []).length : said.matching_files };
  }
  if (d.from === "cleanup") {
    const said = await ask("cleanup_candidates", { path, limit: 200 });
    const rows = once(said.candidates ?? []).map((c) => ({ ...row(said.under)(c), note: c.from_extension_pack ? t("扩展包「{name}」说是「{what}」", { name: c.from_extension_pack, what: c.what }) : c.what, ...(c.from_extension_pack && { pack: c.from_extension_pack }) }));
    const packs = rows.some((r) => r.pack);
    // (what others say can go never counts as what SpaceKnife knows)
    if (name && rows.length) return { rows: bySayer(rows).map(([pack, some]) => ({ ...(pack ? { pack, name: packSays(pack) } : { name, named: true }), group: true, scan: scan_id, value: sum(some), parts: some.flatMap((r) => r.parts).sort((a, b) => b.value - a.value) })), packs, total: sum(rows), under: said.under, ...(said.count > rows.length && { missed: { shown: rows.length, of: said.count } }) };
    return { rows, packs, total: said.more && !files ? said.size_on_disk : sum(rows), under: said.under, count: said.count };
  }
  if (d.from === "kinds") {
    const said = await folder();
    return { rows: (said.by_class ?? []).map((x) => ({ name: CLASS_NAMES[x.class]?.() ?? x.class, id: x.class, of: { ...(path && { in: said.path }), class: x.class }, value: files ? (x.files ?? 0) : x.size_on_disk })), total: files ? said.files : said.size_on_disk, under: said.path };
  }
  if (d.from === "ages") {
    const said = await folder();
    const all = files ? said.files : said.size_on_disk;
    const past = await each(AGES, (days) => older(days * 1440));
    return { rows: [all, ...past].map((n, i) => ({ name: SPAN_NAMES[i](), id: String(i), of: { ...(path && { in: said.path }), ...(i < AGES.length && { after: Math.round(now) - AGES[i] * 86400 }), ...(i && { before: Math.round(now) - AGES[i - 1] * 86400 }) }, value: Math.max(0, n - (past[i] ?? 0)) })), total: all, axis: "span", under: said.path };
  }
  if (d.from === "sizes") {
    const said = await ask("find", { path, query: query || "*", limit: 1 });
    const all = (files ? said.matching_files : said.matching_size_on_disk) ?? 0;
    const STEPS = binEdges();
    // (how much is in files at least so large; a MB of a filter is always 1024 times 1024)
    const large = [all, ...(await each(STEPS, (b) => matching(b % 1024 ** 2 ? `>=${b}b` : `>=${b / 1024 ** 2}mb`)))];
    const rows = large.map((n, i) => ({ name: STEP_NAMES[i](), id: String(i), of: { ...(path && { in: said.under }), ...(query && { query }), ...(i && { min: STEPS[i - 1] }), ...(i < STEPS.length && { max: STEPS[i] }) }, value: Math.max(0, n - (large[i + 1] ?? 0)) }));
    // (no empty ones at the ends)
    const [first, last] = [rows.findIndex((r) => r.value), rows.findLastIndex((r) => r.value)];
    return { rows: rows.slice(Math.max(0, first), last + 1), total: all, axis: "bins", under: said.under };
  }
  if (d.from === "months" || d.from === "days") return over(d, { ask, mark, path, query, files, older, now });
  if (d.from === "where_changed") {
    if (files) throw new Error("where_changed shows sizes, not numbers of files");
    const x = await whereChanged(ask, path, String(d.older_scan_id), scan_id);
    return { rows: x.rows.map((r) => ({ ...r, scan: scan_id })), total: x.total, change: true, was: x.was, under: x.path, unseen: x.unseen, uneven: x.uneven };
  }
  if (d.from === "changes") {
    if (!d.older_scan_id) throw new Error("changes needs older_scan_id");
    if (files) throw new Error("changes shows sizes, not numbers of files");
    const after = await ask("list_children", { path, limit: 500 });
    const before = await ask("list_children", { scan_id: String(d.older_scan_id), path: after.folder?.path ?? path, limit: 500 });
    const older = String(d.older_scan_id);
    const sides = [{ ask, scan_id }, { ask: (name, a) => ask(name, { scan_id: older, ...a }), scan_id: older }];
    const x = await compared(after, before, sides);
    const rows = x.rows.map(({ name: of, path: p, was, now: is, value, gone }) => ({ name: of, ...(!gone && { path: p, scan: scan_id }), value, was, now: is }));
    return { rows: rows.filter((r) => r.value), total: x.now - x.was, change: true, was: x.was, under: after.folder?.path, unseen: x.unseen, uneven: await unevenly(sides, after.folder?.path, x.unseen) };
  }
  if (d.from === "total" && query && list(d.paths).length) {
    const paths = once([...new Set(list(d.paths).filter((x) => typeof x === "string" && x))].slice(0, 30).map((x) => ({ path: x }))).map((x) => x.path);
    const said = await each(paths, (x) => ask("find", { path: x, query, limit: 500 }));
    const parts = said.flatMap((x) => (x.results ?? []).map((y) => ({ path: y.path, value: single(y) })));
    const count = sum(said, "matching_files");
    return { rows: [{ name: name || query, named: !!name, query, group: true, value: sum(said, files ? "matching_files" : "matching_size_on_disk"), scan: scan_id, count, places: parts, ...(said.every(listed) && { parts }) }], under: said[0]?.under };
  }
  if (d.from === "total" && list(d.paths).length) {
    if (query || path) throw new Error("total takes one of path, paths and query with path");
    const paths = [...new Set(list(d.paths).filter((x) => typeof x === "string" && x))];
    if (paths.length > 30) throw new Error("at most 30 paths in one row");
    const said = (await each(paths, (x) => ask("describe", { path: x, top: 1 }))).map(open_);
    const parts = once(said).map((x) => ({ path: x.path, value: worth(x) })).sort((a, b) => b.value - a.value);
    if (parts.length < said.length) throw new Error(`in the paths of ${JSON.stringify(name || "a row")} one is inside another: it would count twice`);
    if (parts.length > 1 && !name) throw new Error("a total of several paths needs a name");
    return { rows: [{ name: name || lastOf(parts[0].path), named: !!name, chosen: true, value: sum(parts), scan: scan_id, at: newest(said), parts, ...(parts.length > 1 ? { group: true } : { path: parts[0].path }) }], under: parts[0].path };
  }
  if (d.from === "total" && query) {
    const said = await ask("find", { path, query, limit: 500 });
    const parts = (said.results ?? []).map((x) => ({ path: x.path, value: single(x) }));
    // (more files than are listed: then nobody can tell whether one of them is in another row too)
    return { rows: [{ name: name || query, named: !!name, query, of: { ...(path && { in: said.under }), query }, value: (files ? said.matching_files : said.matching_size_on_disk) ?? 0, scan: scan_id, count: said.matching_files, places: parts, ...(listed(said) && { parts }) }], under: said.under };
  }
  if (d.from === "total") {
    const said = open_(await ask("describe", { path, top: 1 }));
    return { rows: [{ name: name || lastOf(said.path), named: !!name, chosen: true, path: said.path, scan: scan_id, at: newest([said]), ...(said.kind === "dir" && { files: said.files ?? 0 }), value: worth(said), parts: [{ path: said.path, value: worth(said) }] }], under: said.path };
  }
  if (d.from === "calc") {
    // (a plain number of bytes is a size)
    const formula = /^\s*\d{5,}(?:\.\d+)?\s*$/.test(String(d.formula)) ? `${d.formula} bytes` : String(d.formula);
    const [r] = await work([{ name, formula }], scan_id, { signal, known: known ?? new Map(), now, total });
    if (r.unseen) throw Object.assign(new Error(r.error), { unseen: r.unseen });
    if (r.error) throw new Error(`${r.error}. Correct the formula; where none can say it, give your own number with its unit instead (3 GB), and why`);
    const { value, unit, own, share, maybe, how, said, refs } = r.x;
    if (share || Object.entries(unit).some(([k, v]) => v !== (k === (files ? "n" : "b") ? 1 : 0)) || !unit[files ? "n" : "b"]) throw new Error(`${JSON.stringify(name)} is ${writtenOut(r.x)}: this chart shows ${files ? "numbers of files" : "sizes"}`);
    // (what it is made of is known, and looked at like any other place: a name of the model's can't hide it)
    const { places, more, two } = madeFrom(r.x, scan_id);
    const of = places ?? (await each(r.x.places.slice(0, 12), (path) => ask("describe", { path, top: 1 }).then((x) => ({ path: x.path, value: worth(x) }), (e) => { if (e?.name === "AbortError" || e?.gone || e?.spent) throw e; return null; }))).filter(Boolean);
    return { tree: parse(formula), rows: [{ name, named: true, value, made: how, ...(two && { two }), ...((of.length || more) && { members: of.slice(0, KEPT), count: of.length + more }), ...(refs > 1 && { refs }), ...((own || maybe) && { est: true }), ...(maybe && !own && { maybe: true }), ...(said.length && { said }), ...(words(d.why, 160) && { why: words(d.why, 160) }) }], notes: r.notes };
  }
}

/** How much was last changed in each span of time: up to now, or in one month. */
async function over(d, { ask, mark, path, query, files, older, now }) {
  if (/(?:^|;)\s*\|?\s*m(?:odified)?\s*[<>]/i.test(query)) throw new Error(`${d.from} has its own times: leave \`m\` out of the query`);
  const date = new Date(now * 1000);
  const [year, month, day] = [date.getFullYear(), date.getMonth(), date.getDate()];
  const at = (...x) => new Date(...x).getTime() / 1000;
  const two = (n) => String(n).padStart(2, "0");
  let starts; // where each span begins, and where the last one ends
  let label;
  if (d.from === "days") {
    const [, y, m] = /^(\d{4})-(\d{1,2})$/.exec(d.month ?? "") ?? [];
    if (!empty(d.month) && !(m >= 1 && m <= 12)) throw new Error("month is written like 2026-07");
    if (m && at(+y, m - 1, 1) > now) throw new Error(`${d.month} is still to come`);
    // a month, or five weeks from a Monday on, this one the last
    const first = m ? [+y, m - 1, 1] : [year, month, day - ((date.getDay() + 6) % 7) - 28];
    const end = Math.min(m ? at(+y, +m, 1) : Infinity, at(year, month, day + 1));
    starts = [];
    for (let i = 0; !starts.length || starts.at(-1) < end; i++) starts.push(at(first[0], first[1], first[2] + i));
    label = (x) => `${x.getFullYear()}-${two(x.getMonth() + 1)}-${two(x.getDate())}`;
  } else {
    const step = { month: 1, quarter: 3, year: 12 }[d.step] ?? 1;
    const n = mark === "calendar" ? 36 + month + 1 : step === 12 ? 8 : 12;
    const first = Math.floor(month / step) * step - (n - 1) * step;
    starts = Array.from({ length: n + 1 }, (_, i) => at(year, first + i * step, 1));
    label = (x) => (step === 12 ? String(x.getFullYear()) : step === 3 ? `${x.getFullYear()} Q${x.getMonth() / 3 + 1}` : `${x.getFullYear()}-${two(x.getMonth() + 1)}`);
  }
  const all = query ? await ask("find", { path, query, limit: 1 }) : await ask("describe", { path, top: 100 });
  const total = (query ? (files ? all.matching_files : all.matching_size_on_disk) : files ? all.files : all.size_on_disk) ?? 0;
  const under = all.path ?? all.under;
  // (every month in one go, where the program can: a calendar of three years is 37 questions otherwise)
  const months = d.from === "months" ? await monthsOf(ask, under, query) : null;
  if (months) {
    const key = (s) => { const x = new Date(s * 1000); return `${x.getFullYear()}-${two(x.getMonth() + 1)}`; };
    const much = (from, to) => [...months].reduce((n, [m, x]) => n + ((from === null ? m < to : m !== "" && m >= from && m < to) ? (files ? x.files : x.size) : 0), 0);
    const rows = starts.slice(0, -1).map((s, i) => ({ name: label(new Date(s * 1000)), at: s, of: { ...(path && { in: under }), ...(query && { query }), after: s, before: starts[i + 1] }, value: much(key(s), starts[i + 1] > now ? "~" : key(starts[i + 1])) }));
    return { rows, total: [...months.values()].reduce((n, x) => n + (files ? x.files : x.size), 0), axis: "time", unit: "month", before: much(null, key(starts[0])), under };
  }
  // (whole minutes, upwards: what was changed right at midnight belongs to the new day, whenever one asks)
  const past = await rising(starts, (s) => (s >= now ? total : older(Math.max(1, Math.ceil((now - s) / 60)))));
  const rows = starts.slice(0, -1).map((s, i) => ({ name: label(new Date(s * 1000)), at: s, of: { ...(path && { in: under }), ...(query && { query }), after: s, before: starts[i + 1] }, value: Math.max(0, past[i + 1] - past[i]) }));
  return { rows, total, axis: "time", unit: d.from === "days" ? "day" : "month", before: past[0], under };
}

// ------------------------------------------------------------------ as it was told

/** The numbers of a panel, for `check`: sizes in bytes, shares in percent, how many there are of something,
 *  and every number in its names; `guessed`: what is only estimated in it. */
function numbersIn(p) {
  const all = linesOfPanel(p);
  const lines = all.filter((l) => !l.row?.est);
  const amounts = [p.total, p.undrawn, freed(p), ...lines.flatMap((l) => [l.bytes, ...(l.row?.cells ?? [])])].filter((x) => Number.isFinite(x) && x !== 0).map(Math.abs);
  const names = [...p.rows.flatMap((r) => [!r.named && r.name, r.path, r.query, ...(r.members ?? []).map((m) => m.path)]), ...p.from.flatMap((f) => [f.path, f.query]), ...(p.columns ?? [])].filter(Boolean);
  const digits = names.flatMap((x) => x.normalize("NFKC").replace(/[\s,]/g, "").match(/\d+(?:\.\d+)?/g) ?? []);
  const files = p.measure === "files";
  const about = p.about ?? [];
  const guesses = [...all.filter((l) => l.row?.est).map((l) => l.bytes), ...(p.guessed ? [p.guessed] : [])];
  return {
    size: [...(files ? [] : amounts), ...about.map((x) => x.bytes)],
    share: p.total > 0 ? lines.filter((l) => l.share).map((l) => (100 * Math.abs(l.bytes)) / p.total) : [],
    plain: [...(files ? amounts : []), p.rows.length, p.cut?.of, ...about.map((x) => x.files), ...p.rows.flatMap((r) => [r.count, r.members?.length])].filter((x) => x > 0),
    digits: new Set(digits.flatMap((x) => [x, String(Number(x))])), // (07 is 7, in a month)
    guessed: { size: files ? [] : guesses, share: [], plain: files ? guesses : [] },
  };
}

/** What was worked out before (calc.js) and belongs here: of the same places, or only an estimate. */
function sumsFor(panels, known) {
  const places = panels.flatMap((p) => [...p.from.map((f) => f.path), ...p.rows.flatMap((r) => [r.path, ...(r.members ?? []).map((m) => m.path)])]).filter(Boolean);
  const out = { size: [], share: [], plain: [], other: [], guessed: { size: [], share: [], plain: [], other: [] } };
  for (const x of known?.values() ?? []) {
    if (!x.own && !x.maybe && !(x.places?.length && x.places.every((a) => places.some((b) => samePath(a, b) || within(a, b))))) continue;
    (x.own || x.maybe ? out.guessed : out)[x.share ? "share" : x.unit.b === 1 ? "size" : x.unit.n === 1 ? "plain" : "other"].push(x.share ? x.value * 100 : x.value);
  }
  return out;
}

/** Numbers in words that say how much: "九成", "三百天", "half". */
const HOW_MUCH = /百分之|分之|一半|大半|过半|翻[了一两几]*番|[零〇一二三四五六七八九十百千万亿两几]+(?:点[零一二三四五六七八九]+)?\s*(?:成|倍|折|(?:[多来余个]\s*)*(?:兆|[TGMK]B?(?![a-z]|\s*盘|:)))|[三四五六七八九十百千万亿]+\s*(?:天|年|个月|个|项|份|次)|\bmost of\b|\b(?:half|twice|double|triple|dozens?|hundreds?|thousands?|millions?|billions?|per ?cent)\b/i;

/** 九, 十二, 两百三十: a small number in Chinese as one, or NaN. */
function inDigits(text) {
  let [sum, one] = [0, 0];
  for (const c of text) {
    const n = c === `两` ? 2 : `零一二三四五六七八九`.indexOf(c);
    if (n >= 0) one = n;
    else if (c === `十` || c === `百`) (sum += (one || 1) * (c === `十` ? 10 : 100)), (one = 0);
    else return NaN;
  }
  return sum + one;
}

/** What the model wrote on a chart may repeat a number that stands there, or was worked out about the same
 *  places, rounded as it is written: a size a size, a share a share, a count a count. Any other is not of
 *  this chart, though it may be true of something else: people would read it as measured. One that is only
 *  estimated stays too, but says so. Returns the text with that, and whether there is one: `{ text, est }`. */
function check(text, panels, problems, known = null, words = true) {
  const plain = plainly(text);
  const no = (what) => problems.push(`${JSON.stringify(what)} in ${JSON.stringify(text)} is no number of this chart: leave numbers out of titles, names and notes, the chart shows them`);
  const shown = [...panels.map(numbersIn), sumsFor(panels, known)];
  const guesses = [];
  // (a date is no amount; where the chart itself is about years or months it has to be one of them)
  const dated = shown.some((s) => [...(s.digits ?? [])].some((d) => /^(?:19|20)\d\d$/.test(d)));
  for (const n of numbersOf(text)) {
    if (n.label || (n.date && !dated)) continue;
    if (n.kind !== "other" && shown.some((s) => near(s[n.kind], n) || (n.kind === "plain" && s.digits?.has(n.digits)))) continue;
    if (n.kind !== "other" && shown.some((s) => near(s.guessed[n.kind], n))) guesses.push(n);
    else no(n.said);
  }
  // (a row that is worked out may be called half of something: its formula says what it is)
  const counts = new Set(shown.flatMap((s) => s.plain));
  const word = words && HOW_MUCH.exec(withoutTrueCounts(withoutTrueHalves(plain, panels), [...counts]).replace(/([二两三四五六七八九十百]+)\s*(?:个(?!月|\s*[多来余]?\s*(?:兆|[TGMK]B?(?![a-z]|\s*盘|:)))|项|份)/g, (all, n) => (counts.has(inDigits(n)) ? "" : all)));
  if (word) no(word[0].trim());
  let out = guesses.length ? plain : text;
  for (const n of guesses.reverse()) if (!/(?:约|大概|估计|≈|~|about|around|roughly|approx\.?|some)\s*$/i.test(out.slice(0, n.at))) out = /[\u3400-\u9fff]/.test(out) ? `${out.slice(0, n.at).trimEnd()}约 ${out.slice(n.at)}` : `${out.slice(0, n.at)}about ${out.slice(n.at)}`;
  return { text: out, est: guesses.length > 0 };
}

const SORT = {
  largest: (a, b) => Math.abs(b.value) - Math.abs(a.value),
  name: (a, b) => a.name.localeCompare(b.name),
  oldest: (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity),
  newest: (a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity),
};
const OVER = ["line", "area", "histogram", "calendar"];
/** A part of the whole that is worth a word: less is rounding. */
const worth = (left, total) => left > total / 2000;

/** @param p a panel as reading.js read it; `p.fixed` becomes the panel as it could be drawn, when it can't
 *  @param said what was done to it: `{ ignored, read }`, in words for the model */
async function panel(p, ask, { scan_id, now, folders = true, several = false, strict = false, known = null, signal = null, total = null }, problems, said) {
  let mark = p.mark === "drive" ? "capacity" : p.mark;
  p.fixed = null;
  const wrong = (text, fix = null) => {
    problems.push(text);
    p.fixed = fix?.(p.clear) ?? null;
  };
  const less = (bad) => (c) => (bad.length < c.data.length ? { ...c, data: c.data.filter((x) => !bad.includes(x)) } : null);
  const as = (to) => {
    if (to === mark) return;
    said.read.push(`${mark === "capacity" ? "drive" : mark} as ${to}`);
    mark = to;
  };
  if (p.wrong.length) return wrong(p.wrong.join("; "), (c) => (c.data.length ? c : null));
  if (["flame", "polar", "drives"].includes(mark)) return whole_(p, ask, { mark, scan_id }, wrong, said);
  const skipped = [...p.skipped];
  let { data } = p;
  if (mark === "capacity" && data.some((d) => d.from === "total")) {
    // the whole scan, or all of the drive, is what is used of it: that is worked out anyway, and it is
    // never what could be cleaned up, whatever a row says
    const top = (await ask("describe", { top: 1 })).path;
    const all = (d) => d.from === "total" && !d.query && !d.paths && (!d.path || samePath(d.path, top) || within(top, d.path));
    // (one that is called something else is no such row: which folder it is of has to be said)
    data.filter((d) => all(d) && d[LOOSE] && !callsIt(top, d.name)).forEach((d) => skipped.push({ name: d.name, why: unsaid(d) }));
    if (data.some((d) => all(d) && !(d[LOOSE] && !callsIt(top, d.name)))) said.ignored.push("the row of the whole drive: SpaceKnife shows other used space itself");
    data = data.filter((d) => !all(d));
  }
  if (!data.length && !(mark === "capacity" && (p.rest || p.data.length))) return wrong(skipped.length ? skipped.map((x) => x.why).join("; ") : "a panel needs data", (c) => (c.data.length ? c : null));
  // (of a folder further down it does: the map shows that one small)
  const top = data.length && data.every((d) => d.from === "children" && d.path) ? (await ask("describe", { top: 1 })).path : null;
  if (!folders && ["strip", "tree", "bars"].includes(mark) && !list(p.groups).length && p.measure !== "files" && p.sort !== "name" && data.length && data.every((d) => d.from === "children" && (!d.path || samePath(d.path, top)))) return wrong("the map beside the chat shows the folders by size already, so this tells the user nothing new: group by what they are for instead, a total with a name and all its paths for each");
  const measure = p.measure === "files" ? "files" : "size";
  const got = [];
  const bad = [];
  for (let d of data) {
    const was = d;
    try {
      if (d[LOOSE] && !callsIt((await ask("describe", { top: 1 })).path, d.name)) throw new Error(unsaid(d));
      if (d.path || d.paths) d = await present(d, ask, said);
      got.push({ d: { ...d, was, minus: mark === "waterfall" ? got.length > 0 : d.could_go === true }, ...(await source(d, ask, { mark, measure, scan_id, now, known, signal, total })) });
      for (const n of got.at(-1).notes ?? []) said.read.push(`${d.name}: ${n}`);
    } catch (e) {
      if (e?.name === "AbortError" || e?.gone) throw e;
      skipped.push({ name: d.name ?? d.path ?? "", why: `data ${JSON.stringify(d.from)}${d.path ? ` of ${JSON.stringify(d.path)}` : ""}: ${e.message}`, ...(e.unseen && { unseen: e.unseen }) });
      bad.push(was);
      // (nothing to take away from)
      if (mark === "waterfall" && !got.length) break;
    }
  }
  // (a waterfall can start with the whole scan, but under its own name)
  const start = mark === "waterfall" && bad[0] === data[0] && data[0]?.[LOOSE] ? (c) => (c.data.length > 1 ? { ...c, data: [{ from: "total" }, ...c.data.slice(1)] } : null) : null;
  if (bad.length && (!got.length || (mark === "waterfall" && bad[0] === data[0]))) return wrong(skipped.map((x) => x.why).join("; "), start ?? less(bad));
  if (got.length > 1 && got.every((g) => g.change)) {
    const twice = got.find((g) => got.some((x) => x !== g && (within(g.under, x.under) || (samePath(g.under, x.under) && got.indexOf(x) < got.indexOf(g)))));
    if (twice) return wrong(`${JSON.stringify(twice.under)} lies inside another of these folders: its changes would count twice`, less([twice.d.was]));
    // (a name says in which of them it is)
    const rows = got.flatMap((g) => g.rows.map((r) => ({ ...r, name: `${lastOf(g.under)}${onWindows(g.under) ? "\\" : "/"}${r.name}` })));
    got.push({ ...got[0], rows, total: sum(got, "total"), was: sum(got, "was"), all: got.splice(0) });
  }
  const one = got.length === 1 ? got[0] : null;
  const change = !!one?.change;
  if (change && !one.rows.length) return wrong("nothing in it changed its size between the two scans");
  const unseen = [...got.flatMap((g) => (g.all ?? [g]).flatMap((x) => x.unseen ?? [])), ...skipped.flatMap((x) => x.unseen ?? [])].filter((x, i, all) => all.findIndex((y) => y.path === x.path && !y.older === !x.older) === i);
  const uneven = got.flatMap((g) => g.all ?? [g]).find((g) => g.uneven)?.uneven;
  const out = { mark, title: words(p.title), ...(unseen.length && { unseen }), ...(uneven && { uneven }), measure: change ? "change" : measure, ...(one?.axis && { axis: one.axis }), from: got.flatMap((g) => g.all ?? [g]).map((g) => ({ from: g.d.from, path: g.under, ...(g.packs && { packs: true }), ...(g.d.query && { query: words(g.d.query, 200) }) })), grouped: false, estimated: false };
  if (top && got.every((g) => !samePath(g.under ?? "", top))) out.deeper = true;
  const groups = list(p.groups).filter((g) => g && words(g.name) && list(g.match).length).slice(0, MOST.groups);
  const restOf = typeof p.rest_of === "string";
  let rows = got.flatMap((g) => g.rows);
  // how it looks gives way to what there is to show
  if (one?.axis) {
    if (one.unit === "day" ? !OVER.includes(mark) : !["bars", "strip", ...OVER].includes(mark)) as("histogram");
    if (["line", "area", "calendar"].includes(mark) && one.axis !== "time") as("histogram");
  } else if (OVER.includes(mark)) as("bars");
  if (change && !["bars", "waterfall", "before_after"].includes(mark)) as("bars");
  if (mark === "before_after" && !change) return wrong("before_after shows two times: its data is `changes` or `where_changed`, with the scan_id of the earlier scan", (c) => ({ ...c, mark: "bars" }));
  // (kinds, ages and sizes are one whole, cut already)
  if (mark === "stack" && rows.every((r) => !r.path && !r.parts)) as("strip");
  out.mark = mark;

  // what is worked out, or only estimated, is no part of the disk: it stands beside what is, in no sum
  let stepped = false; // whether the steps of a waterfall are worked out already
  if (rows.some(beside)) {
    if (rows.every((r) => beside(r) && !r.value)) return wrong("all of this is 0: nothing changed, there is nothing to show");
    if (mark === "waterfall" && !change) {
      if (rows.length < 2) return wrong("a waterfall needs steps after the amount where it starts");
      try {
        rows = await stepsOf(got, { files: measure === "files", scan_id, signal, known: known ?? new Map(), now, total }, said);
      } catch (e) {
        if (e?.name === "AbortError" || e?.gone || e?.spent) throw e;
        return wrong(e.step ? `step ${e.step}: ${e.message}` : e.message);
      }
      stepped = true;
      Object.assign(out, { measure: "change", ...(rows.some((r) => r.est) && { estimated: true }) });
    } else if (mark !== "bars" || groups.length || restOf) {
      for (const r of rows.filter(beside)) skipped.push({ name: r.name, why: "what is worked out stands only in bars, beside what was measured" });
      rows = rows.filter((r) => !beside(r));
      if (!rows.length) return wrong(skipped.at(-1).why);
    } else if (rows.some((r) => r.est)) (out.estimated = true), (out.guessed = sum(rows.filter((r) => r.est && !r.members))); // (what is worked out of places of the scan is nothing beside it)
    // (what is less than nothing went away: grown and shrunk, both ways from the middle)
    if (rows.some((r) => r.value < 0) && measure === "size") (out.measure = "change"), delete out.guessed;
  }
  const found = (l) => l.filter((r) => !beside(r));

  // (places in the user's folder and others side by side)
  const whole = restOf ? await ask("describe", { path: words(p.rest_of, 4096) || undefined, top: 1 }).catch((e) => {
    if (e?.gone || e?.name === "AbortError") throw e;
    return { error: e.message };
  }) : null;
  const all = [...rows.filter((r) => r.path), ...rows.flatMap((r) => r.parts ?? []), ...(whole?.path ? [whole] : [])];
  const told = await whereHomeIs(all, ask);
  const root = told ? null : await ask("describe", { top: 1 });
  // all that is in the scan is in its top folder, wherever `~` is
  const lies = (x, outer) => holds(outer, x) || (!!root && folded(x.path) !== folded(outer.path) && samePath(outer.path, root.path));
  if (!told && (["strip", "tree", "flow", "stack", "pareto", "waterfall", "capacity"].includes(mark) || groups.length) && !change) {
    const loose = rows.filter((r, i) => !(mark === "waterfall" && !i)).flatMap((r) => r.parts ?? []);
    if (loose.some((x) => folded(x.path)) && loose.some((x) => !folded(x.path))) return wrong("it can't be told whether one of these folders holds the user's own (~), so something could count twice: take only folders in ~, or only others");
  }

  let proven = false; // that nothing is counted twice, though not all of it is listed
  if (mark === "capacity") {
    if (measure === "files" || groups.length || restOf) return wrong("a drive shows sizes, without groups or rest_of: put together what belongs together with paths", ({ groups: _, rest_of: __, measure: ___, ...c }) => (c.data.length ? c : null));
    const drive = await inDrive(got, ask, wrong, less);
    if (!drive) return;
    ({ rows } = drive);
    Object.assign(out, { total: drive.total, free: { value: drive.free }, ...(worth(drive.other, drive.total) && { rest: { value: drive.other } }), ...(drive.cut && { cut: drive.cut }) });
    out.from.push({ from: "drive", path: drive.path });
  } else if (mark === "waterfall" && !change && !stepped) {
    rows = taken(got, wrong, lies);
    if (!rows) return;
  } else if (rows.every((r) => r.path || r.parts || r.query || beside(r)) && !out.axis) {
    // the same place twice is one row; and where rows are added up, one inside another is no row either
    const adds = ["strip", "tree", "flow", "stack", "pareto"].includes(mark) || groups.length || restOf;
    const seen = new Set();
    rows = rows.filter((r) => !r.path || (!seen.has(flat(real(r))) && seen.add(flat(real(r)))));
    if (adds) {
      const listed = new Set(once(rows.filter((r) => r.path)));
      const totals = rows.filter((r) => !r.path || r.chosen || listed.has(r)); // (what was chosen by name isn't dropped without a word)
      const loose = totals.find((r) => !r.parts);
      proven = !!loose && totals.length > 1 && (await noneTwice(totals, got, ask, measure));
      if (loose && totals.length > 1 && !proven) return wrong(`${JSON.stringify(loose.query)} matches too many files to tell whether one of them would count twice: use folders (paths), or bars`);
      if (!loose && !apart(totals)) return wrong(`some of these lie inside others and would count twice${overlap(totals)}. Choose folders that don't`, less(got.filter((g) => g.rows.every((x) => x.parts?.every((y) => totals.some((o) => o !== x && o.parts?.some((z) => holds(z, y))))) ).map((g) => data.find((d) => d.from === g.d.from && d.path === g.d.path && d.name === g.d.name && d.paths === g.d.paths))));
      rows = totals;
    }
  }
  // (one of them may hold the others, when it isn't known where `~` is)
  const spots = rows.flatMap((r) => r.parts ?? []);
  const blurred = !told && spots.some((x) => folded(x.path)) && spots.some((x) => !folded(x.path));
  const sure = !blurred && found(rows).length > 0 && (proven || apart(found(rows)));
  if (rows.some((r) => beside(r) && r.value < 0)) delete out.total;
  else if (mark !== "capacity") out.total = one && one.d.from !== "calc" && !(blurred && one.d.from === "cleanup") ? (one.total ?? rows[0]?.value) : sure ? sum(found(rows)) : undefined;

  if (restOf) {
    if (!got.every((g) => g.d.from === "total") || !["strip", "bars", "tree", "pareto"].includes(mark)) return wrong("rest_of goes with totals, in a strip, bars, pareto or tree");
    if (whole.error) return wrong(`rest_of: ${whole.error}`);
    const stray = rows.flatMap((r) => r.parts ?? []).find((x) => !lies(x, whole));
    if (stray) return wrong(`${JSON.stringify(stray.path)} is not in ${JSON.stringify(whole.path)}, which rest_of names`, (c) => ({ ...c, rest_of: "" }));
    out.total = (measure === "files" ? whole.files : whole.size_on_disk) ?? 0;
    out.from.push({ from: "rest", path: whole.path });
  }

  const missed = got.find((g) => g.missed)?.missed;
  if (missed) out.cut = missed;
  if (groups.length) {
    if (rows.some((r) => !r.path)) return wrong("only files and folders can be grouped: children, files, matches or cleanup");
    if (one && one.count > rows.length) out.cut = { shown: rows.length, of: one.count, grouped: true };
    const used = new Set();
    const all = rows;
    rows = groups.map((g) => {
      const match = list(g.match).filter((m) => typeof m === "string" && m).slice(0, 200);
      const mine = all.filter((r) => !used.has(r) && match.some((m) => belongs(r, m)));
      mine.forEach((r) => used.add(r));
      return { name: words(g.name, 60), named: true, value: sum(mine), group: true, scan: scan_id, parts: mine.flatMap((r) => r.parts).sort((a, b) => b.value - a.value), ...packNote(mine) };
    });
    const none = rows.filter((r) => !r.parts.length).map((r) => r.name);
    const why = `nothing in the data belongs to ${none.map((x) => JSON.stringify(x)).join(", ")}: match takes paths as they were given, or masks for names`;
    if (none.length === rows.length) return wrong(why, ({ groups: _, ...c }) => c);
    rows = rows.filter((r) => r.parts.length);
    for (const name of none) skipped.push({ name, why });
  }
  out.grouped = rows.some((r) => r.group && r.named); // (what the plugin put together is no idea of the model's)

  if (mark === "scatter") {
    const all = rows.filter((r) => r.at && r.value > 0).sort(SORT.largest);
    rows = all.slice(0, MOST.dots);
    if (rows.length < 3) return wrong("scatter needs at least three files or folders with their dates: files, matches or children", (c) => ({ ...c, mark: "bars" }));
    if (measure === "size" && rows.some((r) => r.files > 0)) out.sized = true; // (the area of a folder's point: how many files)
    const of = one?.count ?? all.length;
    if (of > rows.length) out.cut = { shown: rows.length, of };
  } else if (mark === "capacity") {
    // (as they were put together)
  } else if (OVER.includes(mark)) {
    if (!rows.some((r) => r.value)) return wrong("nothing was changed in that time: choose another");
    if (one.unit) out.unit = one.unit;
    if (mark === "calendar" && one.unit === "month") {
      const first = rows.find((r) => r.value).name.slice(0, 4); // (no empty years before it)
      rows = rows.filter((r) => r.name.slice(0, 4) >= first);
    }
    if (p.running === true && ["line", "area"].includes(mark)) {
      let n = one.before ?? 0;
      rows = rows.map((r) => ({ ...r, value: (n += r.value) }));
      out.running = true;
    } else {
      const left = out.total - sum(rows);
      if (worth(left, out.total)) out.undrawn = left;
      out.total = sum(rows);
    }
  } else if (mark === "waterfall") {
    if (change) {
      const moved = rows.sort(SORT.largest);
      const other = Math.round(one.total - sum(moved.slice(0, 8)));
      rows = [{ name: t("以前"), value: one.was, stand: true }, ...moved.slice(0, 8), ...(other ? [{ name: t("其余"), value: other }] : []), { name: t("现在"), value: one.was + one.total, stand: true }];
    }
    let level = 0;
    rows = rows.map((r) => {
      const from = r.stand ? 0 : level;
      level = r.stand ? r.value : level + r.value;
      return { ...r, from, end: level };
    });
    // (small changes of a large amount can't be seen from zero: then it begins further up, and says so)
    const ends = rows.flatMap((r) => (r.stand ? [r.end] : [r.from, r.end]));
    const [lo, hi] = [Math.min(...ends), Math.max(...ends)];
    if (out.measure === "change" && hi - lo < 0.3 * hi) out.base = Math.max(0, lo - 0.6 * (hi - lo));
    delete out.total;
  } else {
    // (a month in which nothing happened is part of the time that is shown, but not before the first)
    const first = rows.findIndex((r) => r.value);
    rows = out.axis === "time" ? rows.slice(Math.max(0, first)) : rows.filter((r) => r.value || beside(r));
    const chosen = got.every((g) => ["total", "calc"].includes(g.d.from)); // (one by one: none is dropped)
    // (what has an order of its own keeps it: years, months, numbered steps)
    const ordered = chosen && rows.length > 1 && rows.every((r) => /^\D{0,4}(?:19|20)\d\d\b/.test(r.name));
    const sort = mark === "pareto" ? "largest" : (p.sort ?? (out.axis || ordered ? "as_given" : "largest"));
    const most = Math.min(Number.isInteger(p.top) && p.top > 0 ? p.top : several && mark === "bars" ? 6 : mark === "pareto" ? 8 : ["heat", "stack", "before_after"].includes(mark) ? 12 : 10, { strip: 8, heat: 12, stack: 12, flow: 8, tree: 24, pareto: 12, before_after: 14 }[mark] ?? MOST.rows);
    const of = Math.max(rows.length, (!groups.length && one?.count) || 0);
    const keep = mark === "heat" && p.columns === "ages" ? Math.min(6, most) : most;
    let by = "largest";
    if (!out.axis && !chosen && rows.length > keep) {
      if (["oldest", "newest"].includes(sort) && rows.every((r) => r.at)) {
        by = one && one.count > rows.length ? "some" : sort; // (of a part only: not the oldest there is)
        rows = rows.sort(SORT[sort]).slice(0, keep);
      } else {
        // the largest stay, in the order that was asked for
        const top = new Set([...rows].sort(SORT.largest).slice(0, keep));
        rows = rows.filter((r) => top.has(r));
      }
    }
    if (SORT[sort]) rows.sort(SORT[sort]);
    if (p.sort === "name") out.sorted = "name";
    const rest = out.total != null ? out.total - sum(found(rows)) : 0;
    if (["heat", "flow", "stack"].includes(mark)) {
      if (worth(rest, out.total)) out.undrawn = rest;
      if (of > rows.length && !groups.length) out.cut = { shown: rows.length, of, by };
    } else if (mark === "before_after") {
      if (of > rows.length) out.cut = { shown: rows.length, of, by };
      delete out.total;
    } else if (change ? of > rows.length && rest : worth(rest, out.total)) out.rest = { value: rest };
    else if (of > rows.length && !groups.length) out.cut = { shown: rows.length, of, by };
  }
  // (one part of a whole says nothing: then it is simply an amount)
  if (rows.length === 1 && !out.rest && ["strip", "tree", "pareto"].includes(mark)) as("bars"), (out.mark = mark);
  if (rows.length < ({ capacity: 0, waterfall: 2, line: 2, area: 2, histogram: 1, calendar: 1 }[mark] ?? 1)) return wrong("there is not enough in it to draw");

  // in the colours of the map: which kind of file most of it is, or when it was last changed
  const color = COLOURED.includes(mark) ? (p.color ?? (mark === "tree" ? "kinds" : null)) : null;
  if (p.color && !color) said.ignored.push(`color: ${mark === "capacity" ? "drive" : mark} has colours of its own`);
  if (color) {
    const painted = await paint(rows, color, ask);
    if (painted) (rows = painted), Object.assign(out, { color, ...(color === "kinds" && { kinds: [...new Set(rows.map((r) => r.kind).filter(Boolean))] }) });
    else if (p.color) said.ignored.push(`color ${color}: ${color === "ages" ? "it isn't known when these were changed" : "these are of no kind"}`);
  }

  if (["heat", "flow", "stack"].includes(mark)) {
    if (mark === "heat" && rows.some((r) => !r.path)) return wrong("heat needs folders as rows: children, cleanup or total, without groups");
    if (mark !== "heat" && rows.some((r) => !r.parts)) return wrong(`${mark} needs folders as rows: children, cleanup, or total with path or paths`);
    if (mark === "stack" && p.columns === "folders" && rows.some((r) => !r.path)) return wrong("columns folders needs folders as rows, no groups: use columns kinds or ages", (c) => ({ ...c, columns: "kinds" }));
    if (rows.flatMap((r) => (r.path ? [r] : r.parts)).length > LOOKED) return wrong(`${mark} looks into everything that is in a group, at most ${LOOKED} in all: let groups match folders (children), not single files`);
    const same = mark !== "flow" && p.columns === "folders"; // (what is called the same in them)
    const kinds = p.columns !== "ages" && !same;
    const called = new Map(); // names as they are first written
    const cells = await each(rows, async (r) => {
      if (same) {
        const { items = [] } = await ask("list_children", { path: r.path, limit: 200 });
        return new Map(items.filter((x) => x.kind === "dir").map((x) => {
          const id = onWindows(x.path) ? lastOf(x.path).toLowerCase() : lastOf(x.path);
          if (!called.has(id)) called.set(id, lastOf(x.path));
          return [id, (measure === "files" ? x.files : x.size_on_disk) ?? 0];
        }));
      }
      if (kinds) {
        const out = new Map();
        for (const said of await Promise.all((r.path ? [r] : r.parts).map((x) => ask("describe", { path: x.path, top: 1 }))))
          for (const x of said.by_class ?? (said.class ? [{ class: said.class, size_on_disk: said.size_on_disk, files: 1 }] : [])) out.set(x.class, (out.get(x.class) ?? 0) + (measure === "files" ? (x.files ?? 0) : x.size_on_disk));
        return out;
      }
      const past = await each(AGES, async (days) => {
        const all = await Promise.all((r.path ? [r] : r.parts).map((x) => ask("find", { path: x.path, query: `m>${days}d`, limit: 1 })));
        return sum(all, measure === "files" ? "matching_files" : "matching_size_on_disk");
      });
      return new Map([r.value, ...past].map((v, i) => [String(i), Math.max(0, v - (past[i] ?? 0))]));
    });
    let ids = SPAN_NAMES.map((_, i) => String(i));
    if (kinds) ids = [...new Set(cells.flatMap((c) => [...c.keys()]))].map((id) => [id, sum(cells.map((c) => ({ value: c.get(id) })))]).filter((x) => x[1]).sort((a, b) => b[1] - a[1]).map(([id]) => id);
    else if (same) {
      ids = [...called.keys()].filter((id) => cells.filter((c) => c.get(id)).length >= 2).map((id) => [id, sum(cells.map((c) => ({ value: c.get(id) })))]).sort((a, b) => b[1] - a[1]).map(([id]) => id);
      if (!ids.length) return wrong("no folders in these are called the same: use columns kinds or ages", (c) => ({ ...c, columns: "kinds" }));
      out.same = true;
    } else out.spans = true;
    if (!ids.length) return wrong("there is not enough in it to draw");
    // (what flows somewhere has to arrive there: small kinds go together)
    const few = mark !== "heat" && kinds && ids.length > COLUMNS ? ids.splice(COLUMNS - 1) : [];
    if (ids.length > COLUMNS) (out.columns_of = ids.length), (ids.length = COLUMNS);
    out.columns = ids.map((id) => (kinds ? (CLASS_NAMES[id]?.() ?? id) : same ? called.get(id) : SPAN_NAMES[id]()));
    out.cols = ids.map((id) => (kinds ? { class: id } : same ? { below: called.get(id) } : { ...(id < AGES.length && { after: Math.round(now) - AGES[id] * 86400 }), ...(id > 0 && { before: Math.round(now) - AGES[id - 1] * 86400 }) }));
    rows = rows.map((r, i) => ({ ...r, cells: [...ids.map((id) => cells[i].get(id) ?? 0), ...(few.length ? [sum(few.map((id) => ({ value: cells[i].get(id) })))] : [])] }));
    // (what is in none of these columns is part of the row all the same)
    if ((same || mark === "stack") && rows.some((r) => worth(r.value - r.cells.reduce((n, v) => n + v, 0), r.value))) {
      rows = rows.map((r) => ({ ...r, cells: [...r.cells, Math.max(0, r.value - r.cells.reduce((n, v) => n + v, 0))] }));
      out.columns.push(t("其余")), out.cols.push({});
    }
    if (few.length) out.columns.push(t("其余类别")), out.cols.push({});
    if (mark === "heat") delete out.total;
    else out.total = sum(rows);
  }

  const find = (name) => rows.find((r) => r.name === name || (r.path && typeof name === "string" && (samePath(name, r.path) || lastOf(r.path) === name)));
  for (const name of list(p.highlight).filter((x) => typeof x === "string").slice(0, 8)) {
    const r = find(name);
    if (r) r.on = true;
    else said.ignored.push(`highlight ${JSON.stringify(name)}: there is no such row`);
  }
  for (const n of list(p.notes).slice(0, 4)) {
    const r = find(n?.at);
    if (!r && /^(?:others?|(?:the )?rest|其余|其他)$/i.test(n?.at ?? "")) continue; // (what is left over has no place for one)
    if (r) r.say = words(n.text, 60);
    else said.ignored.push(`note at ${JSON.stringify(n?.at)}: there is no such row`);
  }
  // what is kept with the conversation: of a group its largest, and how many there are
  out.rows = rows.map(({ parts, places, chosen: _, full: __, ...r }) => {
    const all = (r.group || r.query ? (parts ?? places ?? []) : []).map(({ path, value }) => ({ path, value }));
    return { ...r, ...(all.length && { members: all.slice(0, KEPT), count: r.count ?? all.length }) };
  });
  // (how large what it is of is may stand in its title)
  const of = [...new Set(out.from.map((f) => f.path).filter(Boolean))].slice(0, 6);
  out.about = (await Promise.all(of.map((path) => ask("describe", { path, top: 1 }).then((x) => ({ path: x.path, bytes: x.size_on_disk ?? 0, files: x.files ?? 1 }), (e) => {
    if (e?.name === "AbortError" || e?.gone) throw e;
    return null;
  })))).filter(Boolean);
  if (skipped.length) (out.skipped = skipped.filter((x) => !x.unseen).map((x) => words(x.name, 60)).filter(Boolean)), said.skipped.push(...skipped.map((x) => `${x.name ? `${JSON.stringify(x.name)}: ` : ""}${x.why}`));
  if (strict) for (const [text, words] of [[out.title, true], ...out.rows.flatMap((r) => [[r.say, true], [r.named && !r.query && r.name, !beside(r)]])]) text && check(text, [out], problems, known, words);
  else mute(out, said, known);
  return out;
}

/** Forms whose rows take a colour. */
const COLOURED = ["bars", "pareto", "strip", "tree", "scatter", "flame", "polar"];
/** The rows with `kind`, the class most of each is of, or `age`, how long ago it was changed as the map counts it
 *  (0: today, to 4: more than a year); null when that can't be told of any. */
async function paint(rows, color, ask) {
  if (color === "ages") {
    const now = Date.now() / 1000;
    const band = (at) => [1, 7, 30, 365].filter((d) => now - at > d * 86400).length;
    return rows.some((r) => r.at) ? rows.map((r) => (r.at ? { ...r, age: band(r.at) } : r)) : null;
  }
  try {
    const kinds = await each(rows, async (r) => {
      if (r.id || r.class) return r.id ?? r.class;
      const of = r.path ? [r] : (r.parts ?? r.places ?? []).slice(0, 12);
      const much = new Map();
      for (const said of await Promise.all(of.map((x) => ask("describe", { path: x.path, top: 1 }))))
        for (const x of said.by_class ?? (said.class ? [{ class: said.class, size_on_disk: said.size_on_disk ?? 1 }] : [])) much.set(x.class, (much.get(x.class) ?? 0) + (x.size_on_disk ?? 0));
      return [...much].sort((a, b) => b[1] - a[1])[0]?.[0];
    });
    return kinds.some(Boolean) ? rows.map((r, i) => (beside(r) ? r : { ...r, kind: kinds[i] ?? "other" })) : null;
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    return null; // (then it stays in one colour)
  }
}

/** Folders on several levels, or all drives: a panel that is made in one piece. */
async function whole_(p, ask, { mark, scan_id }, wrong, said) {
  const files = p.measure === "files";
  const out = { mark, title: words(p.title), measure: files ? "files" : "size", grouped: false, estimated: false };
  if (mark === "drives") {
    const rows = await drivesOf(ask);
    if (!rows.length) return wrong("it isn't known how full the drives are");
    for (const name of list(p.highlight)) for (const r of rows) if (typeof name === "string" && (r.name === name || flat(r.drive) === flat(name) || flat(r.drive).replace(/[\\/:]+$/, "") === flat(name).replace(/[\\/:]+$/, ""))) r.on = true;
    return { ...out, measure: "size", from: [{ from: "drives" }], rows, about: [] };
  }
  if (list(p.groups).length || p.data.length > 1) said.ignored.push(`${mark} shows one folder with what is in it: groups and more data`);
  let d = p.data.find((x) => ["children", "total"].includes(x.from) && !x.query && !(x.paths?.length > 1));
  if (!d && p.data.length) return wrong(`${mark} shows the levels below one folder: its data is one row of children with a path`);
  d = await present({ ...(d ?? { from: "children" }), ...(d?.paths?.length === 1 && { path: d.paths[0] }) }, ask, said);
  const levels = Math.min(LEVELS[1], Math.max(LEVELS[0], Number.isInteger(p.levels) ? p.levels : 3));
  const found = await levelsOf(ask, words(d.path, 4096) || undefined, levels, (i) => (files ? (i.files ?? 1) : (i.size_on_disk ?? 0)), files);
  if (found.rows.length < 3) return wrong("nothing in this folder is large enough for a level of its own");
  let rows = found.rows.map(({ modified, ...r }) => ({ ...r, scan: scan_id, at: seconds(modified) }));
  const color = p.color ?? "kinds";
  // (a colour for each takes a look into it: the small ones are of the branch they are in)
  const large = rows.filter((r) => r.level && (r.class || r.value >= 0.03 * found.total)).slice(0, 30);
  const painted = await paint(color === "ages" ? rows : large, color, ask);
  if (painted) {
    const of = new Map(painted.map((r) => [r.path, r]));
    rows = rows.map((r) => of.get(r.path) ?? r);
    Object.assign(out, { color, ...(color === "kinds" && { kinds: [...new Set(rows.map((r) => r.kind).filter(Boolean))] }) });
  }
  return { ...out, levels, ...(found.hidden > 0 && { hidden: found.hidden }), ...(found.unseen.length && { unseen: found.unseen }), ...(found.unread > 0 && { unread: found.unread }), from: [{ from: "levels", path: found.path }], total: found.total, rows: rows.map(({ class: _, dir: __, ...r }) => r), about: [{ path: found.path, bytes: files ? 0 : found.total, files: files ? found.total : 0 }] };
}

const unsaid = (d) => `the total called ${JSON.stringify(d.name)} doesn't say which folder it is of: give its path, paths or query`;

/** Words for all of it, which say nothing about what it is. */
const ALL = /全部|整个|所有|总共|总计|合计|一共|现在|当前|目前|整块|占用|磁盘|硬盘|盘|文件夹|目录|扫描|的|在|用|\b(?:the|whole|entire|all|everything|total|now|current|currently|today|before|used|drive|disk|folder|directory|scan|of|in|on|it|is|this)\b/gi;
const DISK = /磁盘|硬盘|盘|\b(?:drive|disk)\b/i;
/** Whether a name means the whole of a scan, whose top is `top`: it says just that, or calls it by its name. */
export function callsIt(top, name) {
  const bare = (x) => x.normalize("NFKC").toLowerCase().replace(/[\s\\/:"'()（）「」“”,，.。、·-]/g, "");
  // (of a folder in it the size is not that of the disk)
  if (DISK.test(name) && !/^(?:[A-Za-z]:[\\/]?|\/)$/.test(top) && bare(lastOf(top)) !== bare(name)) return false;
  const left = bare(name.replace(ALL, " "));
  return !left || [top, lastOf(top)].some((x) => bare(x) === left || bare(x) === bare(name));
}

/** Whether a row is worked out by a formula, and so no place on the disk. */
const beside = (r) => r.made !== undefined;

/** A row whose places are there, or could be found, written as the program writes them. */
async function present(d, ask, said) {
  const right = async (path) => {
    try {
      await ask("describe", { path, top: 1 });
      return path;
    } catch (e) {
      if (!isLost(e)) return path; // (what is wrong shows when it is asked for)
      const f = await lookFor(path, (name, a) => ask(name, a));
      if (!f.path) throw new Error(`${f.words}${f.there.length ? ` In it: ${f.there.map((x) => x.path).join(", ")}` : ""}`);
      if (f.path !== path) said.read.push(`${JSON.stringify(path)} as ${JSON.stringify(f.path)}`);
      return f.path;
    }
  };
  return { ...d, ...(d.path && { path: await right(d.path) }), ...(d.paths && { paths: await Promise.all(d.paths.map(right)) }) };
}

/** Takes away what the model wrote on a panel where it has a number that isn't there: its chart is right,
 *  its words are not. The plugin's own stand there then. */
function mute(p, said, known) {
  const honest = (text, words = true) => {
    const wrong = [];
    const { text: out, est } = check(text, [p], wrong, known, words);
    if (wrong.length) said.ignored.push(`${JSON.stringify(text)}, words with a number that isn't in this chart`);
    return wrong.length ? null : { out, est };
  };
  if (p.title) {
    const x = honest(p.title);
    p.title = x?.out ?? "";
    if (x?.est) p.title_est = true;
  }
  for (const r of p.rows) {
    if (r.say) (r.say = honest(r.say)?.out), r.say ?? delete r.say;
    if (!r.named || r.query) continue;
    const x = honest(r.name, !beside(r));
    if (x) r.name = x.out;
    else {
      r.named = false;
      r.name = r.path ? lastOf(r.path) : beside(r) ? t("估算") : trueOf({ ...r, name: "" }) || t("其余");
    }
  }
}

/** What is in a drive: `{ rows, other, free, total, path }`, `other` of it used by what is in no row;
 *  null when that can't be told. */
async function inDrive(got, ask, wrong, less) {
  if (got.some((g) => !["total", "cleanup"].includes(g.d.from))) return wrong("a drive takes totals and cleanup", less(got.filter((g) => !["total", "cleanup"].includes(g.d.from)).map((g) => g.d.was)));
  const rows = [];
  let cut = null;
  for (const g of got) {
    if (g.d.from === "total") rows.push({ ...g.rows[0], ...(g.d.minus === true && { away: true }) });
    else if (g.rows.length) {
      let shown = 0;
      for (const [pack, some] of bySayer(g.rows)) {
        const parts = some.flatMap((r) => r.parts).sort((a, b) => b.value - a.value);
        rows.push({ ...(pack ? { pack, name: packSays(pack) } : { known: true, name: t("认得出、能清理的"), ...(some[0].named && { name: some[0].name, named: true }) }), group: true, away: true, scan: some[0].scan, value: sum(parts), parts });
        shown += parts.length;
      }
      cut = g.missed ?? (g.count > shown ? { shown, of: g.count } : null);
    }
  }
  const loose = rows.find((r) => !r.parts);
  if (loose && rows.length > 1) return wrong(`${JSON.stringify(loose.query)} matches too many files to tell whether one of them would count twice: use folders (paths)`);
  if (!loose && !apart(rows)) return wrong("some of these lie inside others and would count twice: what could be cleaned up must not be in another row", less(got.some((g) => g.d.from === "cleanup") ? got.filter((g) => g.d.from === "total").map((g) => g.d.was) : []));
  const { drives } = await ask("list_drives", {});
  const places = loose ? [{ path: got[0].under }] : rows.length ? rows.flatMap((r) => r.parts) : [{ path: (await ask("describe", { top: 1 })).path }];
  // (all of them in `~`: then it takes the top of the scan to know which drive that is)
  if (places.some((x) => folded(x.path) && !x.full)) {
    const { path } = await ask("describe", { top: 1 });
    if (!folded(path)) await whereHomeIs([...places, { path }], ask);
  }
  const on = (x) => (drives ?? []).filter((d) => d.total > 0 && holds(d, x)).sort((a, b) => b.path.length - a.path.length)[0];
  const all = [...new Set(places.map(on))];
  if (all.length > 1) return wrong("these are on several drives: use a panel for each");
  const [drive] = all;
  if (!drive || !Number.isFinite(drive.free)) return wrong("it isn't known which drive these are on, or how full it is: use a strip");
  const other = drive.total - drive.free - sum(rows);
  if (other < 0) return wrong("the scan has more in it than the drive holds now: it is older, or counts links twice. Use a strip");
  return { rows: [...rows.filter((r) => !r.away), ...rows.filter((r) => r.away)], other, free: drive.free, total: drive.total, path: drive.path, cut };
}

/** The rows of a waterfall: a folder, what is taken away from it, and what is left; null when that is
 *  no such thing. */
function taken(got, wrong, lies) {
  const [first, ...others] = got;
  const start = first.rows[0];
  if (first.d.from !== "total" || !start.path || first.d.minus === true) return wrong("waterfall starts with a total of one folder");
  if (!others.length) return wrong("waterfall needs something that is taken away from the start");
  let away = others.flatMap((g) => g.rows).sort((a, b) => (a.named || b.named ? 0 : b.value - a.value));
  const loose = away.find((r) => !r.parts);
  if (loose && away.length > 1) return wrong(`${JSON.stringify(loose.query)} matches too many files to tell whether one of them is taken away twice: use folders (paths)`);
  const places = loose ? [{ path: others[0].under }] : away.flatMap((r) => r.parts);
  const stray = places.find((x) => !lies(x, start.parts[0]));
  if (stray) return wrong(`${JSON.stringify(stray.path)} is not in ${JSON.stringify(start.path)}, so it can't be taken away from it`);
  if (!loose && !apart(away)) return wrong("some of what is taken away lies inside other things that are: it would count twice");
  // (those the model chose stay; of those SpaceKnife knows, the small ones go together, to be opened)
  const most = away.some((r) => r.named) ? 10 : 6;
  if (away.length > most) {
    const more = away.slice(most - 1);
    away = [...away.slice(0, most - 1), { name: t("其余"), value: sum(more), group: true, scan: more[0].scan, parts: more.flatMap((r) => r.parts).sort((a, b) => b.value - a.value), ...packNote(more) }];
  }
  const left = start.value - sum(away);
  if (left < 0) return wrong("more is taken away than there is");
  return [{ ...start, stand: true }, ...away.map((r) => ({ ...r, value: -r.value })), { name: t("剩下"), value: left, stand: true }];
}

/** What a row of a waterfall is, as `steps` in calc.js takes it. */
function treeOf(g, r, files, scan_id) {
  if (g.tree) return g.tree;
  const { query, paths, path } = g.d;
  if (r.query) return { call: files ? "files" : "size", args: (list(paths).length ? list(paths) : path ? [g.under] : [null]).map((x) => ({ text: x ? `${query} in ${x}` : query })) };
  const here = r.parts ?? (r.path ? [{ path: r.path, value: r.value }] : null);
  if (!here) throw new Error(`${JSON.stringify(r.name)} is no folder, filter or formula: beside formulas, a waterfall takes only those`);
  return { here: here.map((x) => ({ path: x.path, value: x.value, scan: r.scan ?? scan_id })), unit: files ? "n" : "b" };
}
/** The rows of a waterfall with steps that are worked out: the first is where it starts; the last where it ends, when it
 *  is as large as that, and what the steps don't explain is one of its own. Each step is only what those before it left,
 *  and once something was estimated or can't be told, all that comes out in the end is too. */
async function stepsOf(got, { files, ...o }, said) {
  const all = got.flatMap((g, i) => g.rows.map((r) => ({ r, less: i > 0 && !beside(r), tree: treeOf(g, r, files, o.scan_id) })));
  const last = all.at(-1).r;
  const moved = Math.max(0, ...all.slice(1, -1).map((x) => Math.abs(x.r.value)));
  let after = await steps(all, o.scan_id, o);
  // (the last one says what comes out, when it is that, or far too large for a step)
  const ends = all.length > 2 && beside(last) && last.value > 0 && (Math.abs(last.value - after.at(-2).value) <= 0.01 * Math.max(all[0].r.value, last.value) || (last.value > 0.5 * all[0].r.value && last.value > 2 * moved));
  let between = ends ? all.slice(0, -1) : all;
  if (ends) after = after.slice(0, -1);
  // (what is there already adds nothing: that is no step)
  const empty = between.slice(1).filter(({ r }, i) => beside(r) && r.value > 0 && Math.abs(after[i + 1].value - after[i].value) < 1).map((x) => x.r);
  if (empty.length) {
    said.read.push(...empty.map((r) => `${r.name}: left out, all of it is in the amount already`));
    after = after.filter((_, i) => !i || !empty.includes(between[i].r));
    between = between.filter((x) => !empty.includes(x.r));
    if (between.length < 2) throw new Error("no step changes the amount where it starts");
  }
  const flags = (...xs) => (xs.some((x) => x.own) ? { est: true } : xs.some((x) => x.maybe) ? { est: true, maybe: true } : {});
  const rows = between.slice(1).map(({ r, less }, i) => {
    const value = after[i + 1].value - after[i].value;
    if (Math.abs(value - (less ? -r.value : r.value)) < 1) return { ...r, value };
    said.read.push(`${r.name}: some of it was in an earlier step already; this one is only the rest`);
    return { ...r, value, said: [...(r.said ?? []), t("前面的步子里已经有一部分，这里只算剩下的")] };
  });
  const at = after.at(-1);
  const other = ends ? last.value - at.value : 0;
  const end = ends ? { ...last, stand: true } : { name: t("最后"), value: at.value, stand: true, ...flags(at) };
  return [{ ...all[0].r, stand: true }, ...rows, ...(Math.abs(other) > 0.003 * all[0].r.value ? [{ name: t("其余的变化"), value: other, ...flags(at, { own: !!last.est && !last.maybe, maybe: !!last.maybe }) }] : []), end];
}

/** What a panel shows, whatever it is called. */
const keyOf = (p) => JSON.stringify([p.mark, p.data, p.groups ?? null, p.columns ?? null, p.measure ?? null]);

/** A design with its numbers. Fails when nothing of it can be drawn, with every reason and, as `call`, the
 *  same call as it could be drawn, where that can be told.
 *  @param o `missing`: a list; which panels are not in it, and why, goes there. Without one, a number in
 *  the model's words that isn't in the chart is a reason to fail; with one, those words are left out.
 *  `folders`: false refuses a chart of nothing but the folders and their sizes. `there`: the panels that
 *  were drawn before (`keyOf`), which are not drawn again; those of this one are added. `notes`: gets
 *  what was done to the call: `{ ignored, read_as, rows_left_out }`. `known`: what was worked out before, by name (calc.js). */
export async function design(args, { signal, now = Date.now() / 1000, missing = null, folders = true, there = new Set(), notes = {}, known = null, total = null } = {}) {
  const read = readDesign(args);
  const said = { ignored: read.ignored, read: read.read, skipped: [...read.unused] };
  const { scan_id, panels } = read;
  const problems = [...read.wrong];
  if ((!panels.length && !problems.length) || panels.length > MOST.panels) problems.push(`1 to ${MOST.panels} panels`);
  if (typeof scan_id !== "string" || !scan_id) problems.push("scan_id is missing");
  const call = (fixed) => {
    const all = fixed.filter(Boolean).slice(0, MOST.panels);
    return all.length ? { scan_id, title: words(read.title) || words(all[0].title), panels: all } : null;
  };
  const fail = (all, fixed) => {
    throw Object.assign(new Error([...new Set(all)].slice(0, 6).join("; ")), { call: call(fixed) });
  };
  if (problems.length) fail(problems, scan_id ? panels.map((p) => p.clear) : []);
  if (panels.every((p) => there.has(keyOf(p)))) throw new Error("all of this is drawn already");
  const ask = asker(scan_id, signal, MOST.asks, total);
  const out = [];
  const keys = [];
  const fixed = [];
  // (the folders by size beside something else are a comparison, not the map once more)
  if (panels.some((p) => !["strip", "tree", "bars"].includes(p.mark) || p.measure === "files" || p.data.some((d) => d.from !== "children"))) folders = true;
  for (const [i, p] of panels.entries()) {
    if (there.has(keyOf(p))) continue;
    const wrong = [];
    const made = await panel(p, ask, { scan_id, now, folders, several: panels.length > 1, strict: !missing, known, signal, total }, wrong, said);
    if (made && !wrong.length) {
      out.push(made);
      fixed.push(p.clear);
      keys.push(keyOf(p));
      continue;
    }
    fixed.push(p.fixed);
    missing?.push(`panel ${i + 1}${words(p.title) ? ` ${JSON.stringify(words(p.title))}` : ""}: ${wrong.slice(0, 4).join("; ")}`);
    problems.push(...wrong);
  }
  signal?.throwIfAborted();
  if (missing && out.length) problems.length = 0;
  let title = words(read.title) || words(panels[0]?.title);
  const false_ = [];
  const honest = title && check(title, out, false_, known);
  if (false_.length && missing) said.ignored.push(`the title ${JSON.stringify(title)}: it has a number that isn't in the chart, so the chart has a title of its own`), (title = "");
  else problems.push(...false_);
  if (problems.length) fail(problems, fixed);
  const est = !!title && honest.est;
  title = title ? honest.text : nameOfPanel(out[0]);
  for (const k of keys) there.add(k);
  Object.assign(notes, notesOf(said), said.skipped.length && { rows_left_out: said.skipped.slice(0, 8) });
  // (what it says is the largest, and isn't: told to the model, marked when it stays: agent.js)
  const off = [...out.map((p) => untrue(title, p)), ...out.map((p) => untrue(p.title, p))].filter(Boolean).map((x) => ({ ...x, value: size(x.value), other: size(x.other) }));
  const wrote = [title, ...out.flatMap((p) => [p.title, ...p.rows.flatMap((r) => [r.say, r.named && r.name])])].filter(Boolean);
  return { kind: "design", title, ...(est && { title_est: true }), at: Math.round(now), scan: scan_id, panels: out, words: wrote, ...(off.length && { off: off.slice(0, 3) }), ...(missing?.length && { missed: missing.length }) };
}

/** Whether a chart shows what the space is used for: two groups or more that are not just folders under
 *  other names, of a whole. */
export function byPurpose(c) {
  return c?.kind === "design" && c.panels.some((p) => {
    if (p.measure === "change" || p.axis || !(["strip", "tree", "flow", "capacity"].includes(p.mark) || p.grouped || p.from.some((f) => f.from === "rest"))) return false;
    const mine = p.rows.filter((r) => r.named && !r.stand && !r.away && !beside(r) && trueOf(r));
    // (put together from several places, or taken from different folders)
    const parent = (path) => flat(path).split(/[\\/]/).slice(0, -1).join("/");
    return mine.length >= 2 && (mine.some((r) => r.query || r.count > 1) || new Set(mine.map((r) => parent(r.path ?? r.members?.[0]?.path ?? ""))).size > 1);
  });
}

/** Whether a chart says more than how large the folders are, which the map beside the chat shows. */
export const tells = (c) => c?.kind === "design" && (byPurpose(c) || c.panels.some((p) => p.axis || p.spans || p.columns || p.deeper || p.sorted === "name" || ["change", "files"].includes(p.measure) || ["waterfall", "capacity", "drives", "scatter", "before_after", "pareto", "stack", "flame", "polar"].includes(p.mark) || p.color === "ages" || p.from.some((f) => ["cleanup", "kinds", "ages", "files", "rest"].includes(f.from))));

const GRID = ["heat", "flow", "stack"];
/** Whether a chart that was kept can be drawn: it comes back from the disk. */
export const sound = (c) => typeof c?.title === "string" && Array.isArray(c.panels) && c.panels.every(whole);
const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
function whole(p) {
  if (!DRAWN.includes(p?.mark) || !Array.isArray(p.from) || !Array.isArray(p.rows) || (!p.rows.length && p.mark !== "capacity")) return false;
  if (p.unseen !== undefined && !(Array.isArray(p.unseen) && p.unseen.every(isUnseen))) return false;
  if (GRID.includes(p.mark) && !(strings(p.columns) && Array.isArray(p.cols) && p.cols.length === p.columns.length)) return false;
  if (p.mark === "capacity" && !(Number.isFinite(p.free?.value) && p.total > 0)) return false;
  return p.rows.every(
    (r) =>
      typeof r?.name === "string" &&
      Number.isFinite(r.value) &&
      (!GRID.includes(p.mark) || (Array.isArray(r.cells) && r.cells.length === p.columns.length && r.cells.every(Number.isFinite))) &&
      (p.mark !== "drives" || (Number.isFinite(r.free) && r.total > 0)) &&
      (p.mark !== "before_after" || (Number.isFinite(r.was) && Number.isFinite(r.now))) &&
      (!["flame", "polar"].includes(p.mark) || (Number.isInteger(r.level) && Number.isFinite(r.from) && p.total > 0)) &&
      (p.mark !== "calendar" || /^\d{4}-\d\d(?:-\d\d)?$/.test(r.name)) &&
      (r.members === undefined || (Array.isArray(r.members) && r.members.every((m) => typeof m?.path === "string"))),
  );
}

/** The plain chart that comes closest to a design that can't be drawn: arguments for `chart`. */
export function plainer(args) {
  const d = list(list(args.panels)[0]?.data)[0] ?? {};
  const more = { scan_id: args.scan_id, ...(typeof d.path === "string" && d.path && { path: d.path }) };
  if (d.from === "files" || (d.from === "sizes" && !d.query)) return { kind: "ranking", of: "files", ...more };
  if (d.from === "cleanup") return { kind: "ranking", of: "cleanup", ...more };
  if (d.from === "kinds") return { kind: "types", ...more };
  if (d.from === "ages" || (["months", "days"].includes(d.from) && !d.query)) return { kind: "age", ...more };
  if (d.from === "changes" && d.older_scan_id) return { kind: "changes", older_scan_id: d.older_scan_id, ...more };
  if (typeof d.query === "string" && d.query) return { kind: "ranking", query: d.query, ...more };
  return { kind: "share", ...more };
}

// ------------------------------------------------------------------ in words

const count = (n) => Math.round(n).toLocaleString("en-US");
/** A number of a panel, as it is written. */
export const amount = (p, value, stand = false) => (stand && p.measure !== "files" ? size(value) : p.measure === "change" ? signed(value) : p.measure === "files" ? t("{n} 个文件", { n: count(value) }) : value < 0 ? signed(value) : size(value));

const written = (p, r) => (p.mark === "drives" ? t("{a} / {b}", { a: size(r.value), b: size(r.total) }) : r.maybe ? t("约 {size}（可能多算或少算）", { size: amount(p, r.value, r.stand) }) : r.est ? t("约 {size}（模型估的）", { size: amount(p, r.value, r.stand) }) : amount(p, r.value, r.stand));

/** The end of a path; `more`: with the folder it is in, where the names alone are alike. */
export const short = (path, more) => path.split(onWindows(path) ? /[\\/]+/ : /\/+/).filter(Boolean).slice(more ? -2 : -1).join(onWindows(path) ? "\\" : "/") || path;

/** A formula up to so many characters stands there itself; a longer one is opened (ui/design.js). */
export const SHORT = 44;
/** What a row really is, where the model gave it a name or put it together: "" when its name says it. */
export function trueOf(r) {
  if (beside(r)) {
    // (a formula that is just a number says no more than the row does)
    const bare = /^[\d.,]+(?:\s*[A-Z]+)?$/.test(r.made);
    const long = r.made.length > SHORT;
    // (which places are in it is seen without opening it: the largest)
    const few = (r.members ?? []).slice(0, 2).map((m) => lastOf(m.path)).join(t("、"));
    const how = r.maybe || !r.est ? (long ? (few ? t("由 {names} 等 {n} 处算出来的", { names: few, n: count(r.refs ?? 2) }) : t("由 {n} 个数算出来的", { n: count(r.refs ?? 2) })) : t("算出来的：{how}", { how: r.made })) : bare ? (r.why ? t("凭什么估：{why}", { why: r.why }) : t("没有说凭什么估")) : r.why ? (long ? (few ? t("凭 {names} 等 {n} 处估的：{why}", { names: few, n: count(r.refs ?? 2), why: r.why }) : t("凭 {n} 个数估的：{why}", { n: count(r.refs ?? 2), why: r.why })) : t("凭 {how}：{why}", { how: r.made, why: r.why })) : t("凭 {how}，没有说为什么", { how: long ? `${r.made.slice(0, SHORT)}…` : r.made });
    return [how, ...(r.said ?? [])].join(t("。"));
  }
  if (r.group && r.members?.length === 1 && lastOf(r.members[0].path).toLowerCase() === r.name.toLowerCase()) return "";
  if (r.group && r.members?.length) {
    const last = r.members.map((m) => lastOf(m.path));
    const names = r.members.slice(0, 3).map((m) => short(m.path, new Set(last).size < last.length)).join(t("、"));
    return r.count > 3 ? t("{names} 等 {n} 项", { names, n: count(r.count) }) : names;
  }
  if (!r.named) return "";
  if (r.query) return t("符合过滤式「{query}」的", { query: r.query });
  return r.path && lastOf(r.path) !== r.name ? short(r.path) : "";
}

/** What a panel is called: as the model said, or by what it shows when it said nothing. */
export function nameOfPanel(p) {
  if (p.title) return p.title;
  const from = p.from[0]?.from;
  if (p.mark === "capacity") return t("这个盘用了多少");
  if (p.mark === "waterfall") return p.measure === "change" ? t("变了多少") : t("清理以后剩多少");
  if (p.mark === "scatter") return t("文件多大、多久没改");
  if (p.mark === "drives") return t("每个盘用了多少");
  if (["flame", "polar"].includes(p.mark)) return t("一层一层装着什么");
  if (p.mark === "before_after") return p.from[0]?.path ? t("{folder} 以前和现在", { folder: lastOf(p.from[0].path) || p.from[0].path }) : t("以前和现在");
  if (p.axis === "span" || p.spans) return t("多久没改过");
  if (p.axis === "bins") return t("文件有多大");
  if (p.axis === "time") return t("什么时候改的");
  if (p.same) return t("同名的文件夹各有多大");
  if (["heat", "flow", "stack"].includes(p.mark) || from === "kinds") return t("各是哪类文件");
  if (["changes", "where_changed"].includes(from)) return t("变了多少");
  if (from === "files") return t("最大的文件");
  if (from === "cleanup") return p.from[0].packs ? t("SpaceKnife 或扩展包说能清理的") : t("能清理的");
  if (p.rows.every(beside)) return t("算出来的几项");
  if (p.measure === "files") return t("各有多少个文件");
  return p.grouped || p.rows.some((r) => r.named) ? t("用在哪些事情上") : t("各占多少");
}

/** Where a panel's rows are from, in the plugin's words. `known`: a folder that was named in full just
 *  before: its last name is enough. */
export function fromOf(p, known = null) {
  const words = {
    children: (f) => t("{folder} 里的每一项", f),
    files: (f) => t("{folder} 里最大的文件", f),
    matches: (f) => t("{folder} 里符合过滤式「{query}」的", f),
    cleanup: (f) => t("{folder} 里认得出、能清理的", f),
    packs: (f) => t("{folder} 里 SpaceKnife 认得的，和扩展包说能清理的", f),
    kinds: (f) => t("{folder}，按类别", f),
    ages: (f) => t("{folder}，按多久没改过", f),
    sizes: (f) => (f.query ? t("{folder} 里符合过滤式「{query}」的，按文件大小", f) : t("{folder}，按文件大小", f)),
    months: (f) => (f.query ? t("{folder} 里符合过滤式「{query}」的，按最后修改的时间", f) : t("{folder}，按最后修改的时间", f)),
    days: (f) => words.months(f),
    changes: (f) => t("{folder}，和以前的一次扫描比", f),
    where_changed: (f) => t("{folder}，和以前的一次扫描比，一直追到变了的地方", f),
    rest: (f) => t("「其余」是 {folder} 里剩下的", f),
    drive: (f) => t("{folder} 有多大、还空着多少，是画图时查的", f),
    drives: () => t("这台电脑的每个盘，是画图时查的"),
    levels: (f) => t("{folder} 和它里面的几层，太小的没有画", f),
  };
  const all = p.from.filter((f) => words[f.from]).map((f) => (f.packs ? words.packs : words[f.from])({ folder: known && f.path && samePath(f.path, known) ? lastOf(f.path) : (f.path ?? ""), query: f.query ?? "" }));
  return [...new Set(all)].slice(0, 6).join(t("；"));
}

/** What a panel leaves out, or "". */
export function cutOf(p) {
  const out = [];
  if (p.base > 0) out.push(t("横条从 {size} 开始画，不是从零，好看清变化。", { size: size(p.base) }));
  if (p.skipped?.length) out.push(t("{names} 没能画出来。", { names: p.skipped.slice(0, 6).join(t("、")) }));
  if (p.unseen?.length) out.push(missingSays(p.unseen));
  if (p.uneven) out.push(unevenSays(p.uneven));
  if (p.unread > 0) out.push(t("更里面还有 {n} 个文件夹没能读，图上没有。", { n: count(p.unread) }));
  const left = p.cut && { n: count(p.cut.shown), m: count(p.cut.of - p.cut.shown) };
  if (p.cut && ["oldest", "newest", "some"].includes(p.cut.by)) out.push(p.cut.by === "oldest" ? t("只画了最旧的 {n} 项，另外 {m} 项没有画。", left) : p.cut.by === "newest" ? t("只画了最新的 {n} 项，另外 {m} 项没有画。", left) : t("只画了 {n} 项，另外 {m} 项没有画。", left));
  else if (p.cut) out.push(p.cut.grouped ? t("只有最大的 {n} 项分了组，一共 {m} 项。", { n: count(p.cut.shown), m: count(p.cut.of) }) : t("只画了最大的 {n} 项，另外 {m} 项没有画。", { n: count(p.cut.shown), m: count(p.cut.of - p.cut.shown) }));
  if (p.hidden > 0) out.push(t("还有 {n} 个大文件夹没有看里面，它们上面是空着的。", { n: count(p.hidden) }));
  if (p.undrawn > 0) out.push(t("没有画进来的还有 {size}。", { size: amount(p, p.undrawn) }));
  if (p.columns_of && p.same) out.push(t("只列了最大的 {n} 个同名文件夹，一共 {m} 个。", { n: p.cols.filter((x) => x.below).length, m: p.columns_of }));
  else if (p.columns_of) out.push(t("只列了最多的 {n} 类，一共 {m} 类。", { n: p.columns.length, m: p.columns_of }));
  return out.join("");
}

/** What would be free in a drive without all that could go; null where nothing could. */
export const freed = (p) => (p.mark === "capacity" && p.rows.some((r) => r.away) ? p.free.value + sum(p.rows.filter((r) => r.away)) : null);

/** That in words. What the model picked, or an extension pack, is not called ready to be cleaned up:
 *  nobody but they say so. */
export const freedWords = (p) => (p.rows.every((r) => !r.away || r.known) ? t("能清理的都清掉的话，空着的大约是 {size}。", { size: amount(p, freed(p)) }) : p.rows.every((r) => !r.away || r.known || r.pack) ? t("标出来的都清掉的话，空着的大约是 {size}。里面有的只是扩展包说能清，SpaceKnife 不认得，要你自己看。", { size: amount(p, freed(p)) }) : t("模型标出来的这几项都清掉的话，空着的大约是 {size}。能不能清，要你自己看。", { size: amount(p, freed(p)) }));

/** The rows of a panel with what stands beside them: `{ name, value, share, bytes, row?, what? }`; `what`:
 *  "rest" or "free", which is no row. */
export function linesOfPanel(p) {
  const parts = p.total > 0 && !p.estimated && p.measure !== "change" && (["strip", "tree", "flow", "stack", "pareto", "flame", "polar", "capacity"].includes(p.mark) || p.rest || p.axis || p.from[0]?.from === "kinds") && !p.running;
  const share = (v) => (parts ? percent(v, p.total) : "");
  const line = (r) => ({ name: r.name, value: written(p, r), share: p.mark === "drives" ? percent(r.value, r.total) : share(r.value), bytes: r.value, row: r });
  const other = (what, name, v) => ({ name, value: amount(p, v.value), share: share(v.value), bytes: v.value, what });
  if (p.mark === "capacity") return [...p.rows.filter((r) => !r.away).map(line), ...(p.rest ? [other("rest", t("其余用掉的"), p.rest)] : []), ...p.rows.filter((r) => r.away).map(line), other("free", t("还空着的"), p.free)];
  return [...p.rows.map(line), ...(p.rest ? [other("rest", p.grouped && p.mark !== "waterfall" && !p.from.some((f) => f.from === "rest") ? t("没有分进去的") : t("其余"), p.rest)] : [])];
}

/** Of a panel with many rows those that say most, in their order: spans of time in which something
 *  happened, the largest of them. */
export function telling(p, most) {
  const lines = linesOfPanel(p);
  // (of folders in folders the largest, without the whole itself, in their order)
  if (["flame", "polar"].includes(p.mark)) {
    const top = new Set(lines.filter((l) => l.row?.level).sort((a, b) => b.bytes - a.bytes).slice(0, most));
    return lines.filter((l) => top.has(l));
  }
  if (p.axis !== "time" || lines.length <= most) return lines.slice(0, p.mark === "scatter" ? most : undefined);
  const top = new Set(lines.filter((l) => l.bytes > 0).sort((a, b) => b.bytes - a.bytes).slice(0, most));
  return lines.filter((l) => top.has(l));
}

/** How long the longest bar of a panel stands for, by its form; 0: it has no bars that begin at one line. */
const longest = (p) => (p.mark === "before_after" ? Math.max(1, ...p.rows.map((x) => Math.max(x.was, x.now))) : ["bars", "stack"].includes(p.mark) ? Math.max(1, ...p.rows.map((x) => Math.abs(x.value))) : 0);
const sameScale = (p) => (p.mark === "before_after" ? p.mark : `${p.measure}${p.rows.some((x) => x.value < 0) ? " both" : ""}`);
/** Bars of one kind beside each other in a chart are drawn to one scale, or their lengths would lie; unless the small
 *  ones vanished, which is said: `{ of(p), apart }`, `of` what the longest bar of a panel stands for. */
export function scalesOf(c) {
  const most = new Map();
  const least = new Map();
  for (const p of c.panels) {
    const n = longest(p);
    if (!n) continue;
    most.set(sameScale(p), Math.max(most.get(sameScale(p)) ?? 0, n));
    least.set(sameScale(p), Math.min(least.get(sameScale(p)) ?? Infinity, n));
  }
  const fits = (p) => most.get(sameScale(p)) <= 25 * least.get(sameScale(p));
  return { of: (p) => (longest(p) && fits(p) ? most.get(sameScale(p)) : longest(p)), apart: c.panels.some((p) => longest(p) && !fits(p)) };
}

/** What the model is told of numbers that it only wanted to know. */
export function numbersOnly(c, more) {
  const { shown: _, note: _n, ...rest } = JSON.parse(designToModel(c));
  return JSON.stringify({ shown: false, note: "The user sees none of this. To show it, call the tool without numbers_only, in the form that says it best.", ...rest, ...more });
}
/** What is said under a chart about what in it is not the program's. */
export function madeBy(c) {
  const out = [];
  if (c.missed > 0) out.push(t("还有 {n} 块没能画出来。", { n: c.missed }));
  if (c.panels.some((p) => p.grouped)) out.push(t("分组是模型分的。"));
  if (c.panels.some((p) => p.estimated)) out.push(t("带斜纹、写着「约」的不是 SpaceKnife 量的，没有算进扫描的合计。"));
  if (scalesOf(c).apart) out.push(t("几块大小差得太多，各画各的刻度，长短不能跨块比。"));
  for (const x of c.off ?? []) out.push(t("标题里说「{name}」{said}，图上不是：它 {value}，「{best}」{other}。", x));
  out.push(t("标题、名字和说明是模型写的，数字来自扫描。"));
  return out.join("");
}

export function designToModel(c) {
  return JSON.stringify({
    shown: true,
    note: "The user sees this chart here, with all of these names and numbers. Don't list them again, in a table or otherwise: say what they mean, and what a chart can't show.",
    title: c.title,
    panels: c.panels.map((p) => ({
      mark: p.mark,
      ...(p.title && { title: p.title }),
      ...(p.mark !== "scatter" && p.total != null && { total: amount(p, p.total) }),
      ...(cutOf(p) && { left_out: cutOf(p) }),
      ...(p.columns && { columns: p.columns }),
      ...(freed(p) != null && { free_without_these: amount(p, freed(p)) }),
      rows: telling(p, 12).slice(0, 26).map((l) => [(!l.row?.named && l.row?.path) || l.name, l.value, ...(l.share ? [l.share] : []), ...(l.row?.cells ? l.row.cells.map((v) => amount(p, v)) : []), ...(l.row?.was !== undefined ? [`${size(l.row.was)} → ${size(l.row.now)}`] : []), ...(l.row?.free !== undefined ? [`${size(l.row.free)} free`] : [])]),
      ...(p.rows.length > telling(p, 12).length && { more_rows: p.rows.length - telling(p, 12).length }),
    })),
  });
}

export const designText = (c) =>
  [`[${c.title}]`, ...c.panels.flatMap((p) => [...(c.panels.length > 1 ? [nameOfPanel(p)] : []), fromOf(p), ...telling(p, 40).map((l) => `  ${l.value.padStart(9)}  ${l.share.padStart(4)}  ${l.row?.named || !l.row?.path ? `${l.name}${l.row && trueOf(l.row) ? `（${trueOf(l.row)}）` : ""}` : l.row.path}${l.row?.cells ? `  (${p.columns.map((n, i) => `${n} ${amount(p, l.row.cells[i])}`).join(", ")})` : ""}`), cutOf(p)].filter(Boolean)), madeBy(c)].join("\n");
