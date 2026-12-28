// Charts a model designs itself: it describes them (`designTool`), as in a very small Vega-Lite, and
// never draws. Which numbers there are, it only says by where they come from: the plugin asks the
// program for them (`design`), sorts, adds up and groups them as it was told, and ui/design.js draws
// the result. What is the model's own in it is said on the chart: its names, its groups, its estimates.
//
// What is added up is counted once: every row knows the places it is made of (`parts`), the same place
// or one inside another never goes into a sum twice, and what is taken away must lie in what it is
// taken from. Where that can't be told, nothing is drawn.
//
//   { kind: "design", title, scan, panels, words }
//     words: every text in it that the model wrote (doubt.js reads them)
//   panel: { mark, title, measure, axis?, from, rows, total?, rest?, columns?, kinds?, cut?, grouped, estimated }
//     measure: "size", "files" or "change"; axis: "time" or "span"; from: where the rows are from
//     total: of the whole, where there is one; rest: { value }, what the rows leave of it
//     cut: { shown, of }: rows that were left out and are in no `rest`; `of` null: more than were asked for
//     rows: { name, named?, path?, query?, scan?, value, at?, id?, kind?, note?, est?, on?, say?, group?,
//             members?, count?, cells?, stand?, from?, end? }
//       named: the name is the model's; members: [{ path, value }], what a group is made of, largest
//       first, of `count`; at: when it was last changed, in seconds; est: the model's estimate, which
//       is in no sum; on: to stand out; say: a note at it; cells: one number for each column

import { size, t } from "./i18n.js";
import { flat, nameOf as lastOf, onWindows, samePath, within } from "./paths.js";
import { inside, percent, signed, CLASS_NAMES, SPAN_NAMES, AGES } from "./charts.js";

export const DESIGN = "design_chart";

export const MARKS = ["bars", "strip", "line", "area", "scatter", "tree", "heat", "waterfall"];
const FROM = ["children", "files", "matches", "cleanup", "kinds", "ages", "months", "changes", "total", "estimate"];
/** Limits of one chart: what a narrow panel can hold, and what the program is asked for it. */
const MOST = { panels: 4, sources: 12, groups: 12, rows: 24, dots: 300, asks: 60, text: 90 };
/** How many places of a group are kept, to be seen and checked. */
const KEPT = 100;

export const designTool = {
  name: DESIGN,
  description:
    "Draws a chart you design, from the scan's own numbers. You say where the numbers come from and how to show them, never the numbers themselves. Use it when `chart` has no kind for what you want to show: your own groups, several things side by side, change over time, what is left after a cleanup. The user sees every name and number in it, so don't list them again.",
  input_schema: {
    type: "object",
    required: ["scan_id", "title", "panels"],
    properties: {
      scan_id: { type: "string", description: "The scan the numbers come from" },
      title: { type: "string", description: "What the chart shows, in a few words, without numbers" },
      panels: {
        type: "array",
        description: "1 to 4 small charts, side by side where there is room. Usually one",
        items: {
          type: "object",
          required: ["mark", "data"],
          properties: {
            mark: { type: "string", enum: MARKS, description: "bars: compare amounts. strip: parts of a whole, up to 8. tree: parts of a whole, more of them. line or area: over time. scatter: single files by age and size. heat: a table of rows by `columns`. waterfall: a start (total of a folder), what is taken away from it (minus), and what is left; or `changes`" },
            title: { type: "string", description: "Only with several panels" },
            data: {
              type: "array",
              description: "Where the rows come from; several are put together in this order",
              items: {
                type: "object",
                required: ["from"],
                properties: {
                  from: { type: "string", enum: FROM, description: "children: what is directly in the folder. files: its largest files. matches: files that match `query`. cleanup: what SpaceKnife knows how to clean. kinds: by kind of file. ages: by how long ago files were changed. months: how much was last changed in each `step`, for line and area. changes: against `older_scan_id`. total: one row, the size of the folder, of several `paths` together, or of all that matches `query` in it. estimate: one row with your own estimate, for bars only: it is drawn as such and goes into no sum" },
                  path: { type: "string", description: "The folder; without it the top of the scan" },
                  paths: { type: "array", items: { type: "string" }, description: "For total: several folders or files as one row, such as all that belongs to one purpose" },
                  query: { type: "string", description: "For matches, months and total: as for `find`" },
                  name: { type: "string", description: "For total and estimate: what the row is called. The user sees the real place beside it" },
                  older_scan_id: { type: "string", description: "For changes" },
                  step: { type: "string", enum: ["month", "quarter", "year"], description: "For months" },
                  minus: { type: "boolean", description: "For waterfall: taken away. It must lie in the start" },
                  bytes: { type: "number", description: "For estimate only: your estimate in bytes" },
                },
              },
            },
            groups: {
              type: "array",
              description: "Your own groups: rows that match go together under your name, the others into \"other\"",
              items: { type: "object", required: ["name", "match"], properties: { name: { type: "string" }, match: { type: "array", items: { type: "string" }, description: "Paths, or name patterns such as `*.ckpt` or `node_modules`" } } },
            },
            rest_of: { type: "string", description: "With several totals: also show, as \"other\", what they leave of this folder (\"\" for the whole scan)" },
            columns: { type: "string", enum: ["kinds", "ages"], description: "For heat" },
            measure: { type: "string", enum: ["size", "files"], description: "size on disk (default), or how many files" },
            sort: { type: "string", enum: ["largest", "name", "oldest", "newest", "as_given"], description: "Default: largest first" },
            top: { type: "integer", description: "Keep this many rows, 1 to 24; the others become one row" },
            running: { type: "boolean", description: "For line and area: each point adds up all before it" },
            highlight: { type: "array", items: { type: "string" }, description: "Names of the rows to stand out" },
            notes: { type: "array", items: { type: "object", required: ["at", "text"], properties: { at: { type: "string", description: "The name of a row" }, text: { type: "string", description: "A few words" } } } },
          },
        },
      },
    },
  },
};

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
function asker(scan_id, signal) {
  let left = MOST.asks;
  const said = new Map();
  return (name, args) => {
    const key = JSON.stringify([name, args]);
    if (!said.has(key)) {
      if (left-- <= 0) throw new Error("this needs too many lookups: fewer rows, columns or steps of time");
      said.set(key, sk.tools.call(name, { scan_id, ...args }, { signal }));
    }
    return said.get(key);
  };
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

/** What each source takes; anything else would be believed to count, so it is refused. */
const TAKES = {
  children: ["path"],
  files: ["path"],
  matches: ["path", "query"],
  cleanup: ["path", "minus"],
  kinds: ["path"],
  ages: ["path"],
  months: ["path", "query", "step"],
  changes: ["path", "older_scan_id"],
  total: ["path", "paths", "query", "name", "minus"],
  estimate: ["name", "bytes"],
};
const empty = (v) => v === undefined || v === null || v === "" || v === false || (Array.isArray(v) && !v.length);

/** The folders around a path, and itself. */
function* upwards(path) {
  const win = onWindows(path);
  for (let p = flat(path, win); p; ) {
    yield p;
    const cut = Math.max(p.lastIndexOf(win ? "\\" : "/"), 0);
    if (!cut) return;
    p = p.slice(0, cut);
  }
}

/** Of things with a `path`, those that are not there already, nor inside another of them. */
export function once(items) {
  const all = new Set(items.map((x) => flat(x.path)));
  const seen = new Set();
  return items.filter((x) => {
    const [me, ...around] = upwards(x.path);
    if (seen.has(me) || around.some((p) => all.has(p))) return false;
    seen.add(me);
    return true;
  });
}

/** Whether the rows can be added up: made of places, none of which is in two of them. */
function apart(rows) {
  const parts = rows.flatMap((r) => r.parts ?? []);
  return rows.every((r) => r.parts) && once(parts).length === parts.length;
}

/** One source → `{ rows, total, axis?, under, more? }`; `total`: of the whole, also of what is not in
 *  `rows`; `more`: there are more than were asked for. */
async function source(d, ask, { measure, scan_id, now }) {
  if (!TAKES[d.from]) throw new Error(`from ${JSON.stringify(d.from)}: use ${FROM.join(", ")}`);
  const odd = Object.keys(d).filter((k) => k !== "from" && !TAKES[d.from].includes(k) && !empty(d[k]));
  if (odd.length) throw new Error(`${d.from} takes no ${odd.join(", ")}`);
  const path = words(d.path, 4096) || undefined;
  const query = words(d.query, 1000);
  const name = words(d.name, 60);
  const files = measure === "files";
  const worth = (i) => (files ? (i.files ?? 1) : (i.size_on_disk ?? 0));
  const row = (under) => (i) => ({ name: inside(i.path ?? i.name, under), path: i.path, scan: scan_id, value: worth(i), at: seconds(i.modified), parts: [{ path: i.path, value: worth(i) }] });
  const folder = async () => {
    const said = await ask("describe", { path, top: 100 });
    if (said.kind !== "dir") throw new Error(`${said.path} is not a folder`);
    return said;
  };
  const older = async (minutes) => {
    const said = await ask("find", { path, query: [query, `m>${minutes}min`].filter(Boolean).join(";"), limit: 1 });
    return (files ? said.matching_files : said.matching_size_on_disk) ?? 0;
  };
  if (d.from === "children") {
    const said = await ask("list_children", { path, limit: 500 });
    return { rows: (said.items ?? []).map(row(said.folder?.path)), total: files ? (said.folder?.files ?? 0) : (said.folder?.size_on_disk ?? 0), under: said.folder?.path, count: said.total };
  }
  if (d.from === "files") {
    const said = await folder();
    return { rows: (said.largest_files ?? []).map(row(said.path)), total: files ? said.files : said.size_on_disk, under: said.path, count: said.files };
  }
  if (d.from === "matches") {
    if (!query) throw new Error("matches needs a query");
    const said = await ask("find", { path, query, limit: 500 });
    return { rows: (said.results ?? []).map(row(said.under)), total: files ? said.matching_files : said.matching_size_on_disk, under: said.under, count: said.matching_files };
  }
  if (d.from === "cleanup") {
    const said = await ask("cleanup_candidates", { path, limit: 200 });
    const rows = once(said.candidates ?? []).map((c) => ({ ...row(said.under)(c), note: c.from_extension_pack ? t("扩展包「{name}」说是「{what}」", { name: c.from_extension_pack, what: c.what }) : c.what }));
    return { rows, total: said.more && !files ? said.size_on_disk : sum(rows), under: said.under, count: said.count };
  }
  if (d.from === "kinds") {
    const said = await folder();
    return { rows: (said.by_class ?? []).map((x) => ({ name: CLASS_NAMES[x.class]?.() ?? x.class, id: x.class, value: files ? (x.files ?? 0) : x.size_on_disk })), total: files ? said.files : said.size_on_disk, under: said.path };
  }
  if (d.from === "ages") {
    const said = await folder();
    const all = files ? said.files : said.size_on_disk;
    const past = await each(AGES, (days) => older(days * 1440));
    return { rows: [all, ...past].map((n, i) => ({ name: SPAN_NAMES[i](), id: String(i), value: Math.max(0, n - (past[i] ?? 0)) })), total: all, axis: "span", under: said.path };
  }
  if (d.from === "months") return over(d, { ask, path, query, files, older, now });
  if (d.from === "changes") {
    if (!d.older_scan_id) throw new Error("changes needs older_scan_id");
    if (files) throw new Error("changes shows sizes, not numbers of files");
    const after = await ask("list_children", { path, limit: 500 });
    const before = await ask("list_children", { scan_id: String(d.older_scan_id), path: after.folder?.path ?? path, limit: 500 });
    const key = (i) => flat(i.path ?? i.name);
    const was = new Map((before.items ?? []).map((i) => [key(i), i]));
    const rows = (after.items ?? []).map((i) => {
      const old = was.get(key(i));
      was.delete(key(i));
      return { name: i.name, path: i.path, scan: scan_id, value: (i.size_on_disk ?? 0) - (old?.size_on_disk ?? 0) };
    });
    for (const i of was.values()) rows.push({ name: i.name, value: -(i.size_on_disk ?? 0) });
    return { rows: rows.filter((r) => r.value), total: (after.folder?.size_on_disk ?? 0) - (before.folder?.size_on_disk ?? 0), change: true, was: before.folder?.size_on_disk ?? 0, under: after.folder?.path };
  }
  if (d.from === "total" && list(d.paths).length) {
    if (query || path) throw new Error("total takes one of path, paths and query with path");
    const paths = [...new Set(list(d.paths).filter((x) => typeof x === "string" && x))];
    if (paths.length > 30) throw new Error("at most 30 paths in one row");
    const said = await each(paths, (x) => ask("describe", { path: x, top: 1 }));
    const parts = once(said).map((x) => ({ path: x.path, value: worth(x) })).sort((a, b) => b.value - a.value);
    if (parts.length < said.length) throw new Error(`in the paths of ${JSON.stringify(name || "a row")} one is inside another: it would count twice`);
    if (parts.length > 1 && !name) throw new Error("a total of several paths needs a name");
    return { rows: [{ name: name || lastOf(parts[0].path), named: !!name, chosen: true, value: sum(parts), scan: scan_id, parts, ...(parts.length > 1 ? { group: true } : { path: parts[0].path }) }], under: parts[0].path };
  }
  if (d.from === "total" && query) {
    const said = await ask("find", { path, query, limit: 500 });
    const parts = (said.results ?? []).map((x) => ({ path: x.path, value: worth(x) }));
    // (more files than are listed: then nobody can tell whether one of them is in another row too)
    return { rows: [{ name: name || query, named: !!name, query, value: (files ? said.matching_files : said.matching_size_on_disk) ?? 0, scan: scan_id, count: said.matching_files, places: parts, ...(said.matching_files <= parts.length && { parts }) }], under: said.under };
  }
  if (d.from === "total") {
    const said = await ask("describe", { path, top: 1 });
    return { rows: [{ name: name || lastOf(said.path), named: !!name, chosen: true, path: said.path, scan: scan_id, value: worth(said), parts: [{ path: said.path, value: worth(said) }] }], under: said.path };
  }
  if (d.from === "estimate") {
    if (!(d.bytes > 0) || d.bytes > 1e18) throw new Error("estimate needs bytes, your estimate as a number");
    if (files) throw new Error("estimate gives a size, not a number of files");
    if (!name) throw new Error("estimate needs a name");
    return { rows: [{ name, named: true, value: d.bytes, est: true }] };
  }
}

/** How much was last changed in each span of time, up to now. */
async function over(d, { ask, path, query, files, older, now }) {
  if (/(?:^|;)\s*\|?\s*m(?:odified)?\s*[<>]/i.test(query)) throw new Error("months has its own times: leave `m` out of the query");
  const step = { month: 1, quarter: 3, year: 12 }[d.step] ?? 1;
  const date = new Date(now * 1000);
  const start = (back) => new Date(date.getFullYear(), Math.floor(date.getMonth() / step) * step - back * step, 1).getTime() / 1000;
  const n = step === 12 ? 8 : 12;
  const starts = Array.from({ length: n }, (_, i) => start(n - 1 - i));
  const label = (s) => {
    const x = new Date(s * 1000);
    return step === 12 ? String(x.getFullYear()) : step === 3 ? `${x.getFullYear()} Q${x.getMonth() / 3 + 1}` : `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}`;
  };
  const all = query ? await ask("find", { path, query, limit: 1 }) : await ask("describe", { path, top: 100 });
  const total = (query ? (files ? all.matching_files : all.matching_size_on_disk) : files ? all.files : all.size_on_disk) ?? 0;
  const past = await each(starts, (s) => older(Math.max(1, Math.round((now - s) / 60))));
  const rows = starts.map((s, i) => ({ name: label(s), at: s, value: Math.max(0, (past[i + 1] ?? total) - past[i]) }));
  return { rows, total, axis: "time", before: past[0], under: all.path ?? all.under };
}

// ------------------------------------------------------------------ as it was told

/** What the user reads in a panel, for `check`: its sizes and shares as they are written, and every
 *  number in its names. */
function writtenIn(p) {
  const tight = (x) => x.normalize("NFKC").replace(/[\s,]/g, "").toUpperCase();
  const lines = linesOfPanel(p);
  const sizes = new Set([p.total != null && amount(p, p.total), ...lines.flatMap((l) => [l.value, l.share, ...(l.row?.cells ?? []).map((v) => amount(p, v))])].filter(Boolean).map(tight));
  const names = [...p.rows.flatMap((r) => [!r.named && r.name, r.path, r.query, ...(r.members ?? []).map((m) => m.path)]), ...p.from.flatMap((f) => [f.path, f.query]), ...(p.columns ?? [])].filter(Boolean);
  return { sizes, numbers: new Set(names.flatMap((x) => tight(x).match(/\d+(?:\.\d+)?/g) ?? [])) };
}

/** Numbers in words that say how much: "九成", "三百天", "half". */
const HOW_MUCH = /百分之|分之|一半|大半|过半|翻[了一两几]*番|[零〇一二三四五六七八九十百千万亿两几]+(?:点[零一二三四五六七八九]+)?\s*(?:成|倍|折|[TGMK]B?(?![a-z]))|[三四五六七八九十百千万亿]+\s*(?:天|年|个月|个|项|份|次)|\b(?:half|twice|double|triple|dozens?|hundreds?|thousands?|millions?|billions?|per ?cent)\b/i;

/** What the model wrote on a chart may repeat a number that stands there, to the letter; any other is
 *  refused: people read it as measured. */
function check(text, panels, problems) {
  const plain = text.normalize("NFKC");
  const no = (what) => problems.push(`${JSON.stringify(what)} in ${JSON.stringify(text)} is no number of this chart: leave numbers out of titles, names and notes, the chart shows them`);
  const shown = panels.map(writtenIn);
  for (const [all, digits, unit] of plain.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*([TGMK]i?B|[TGMK](?![a-z])|%|倍|成|折|[x×](?![a-z0-9]))?/gi)) {
    const n = digits.replaceAll(",", "");
    const u = unit?.toUpperCase().replace("IB", "B");
    if (!shown.some((s) => (u ? s.sizes.has(n + (/^[TGMK]$/.test(u) ? `${u}B` : u)) : s.numbers.has(n)))) no(all.trim());
  }
  const word = HOW_MUCH.exec(plain);
  if (word) no(word[0].trim());
}

const SORT = {
  largest: (a, b) => Math.abs(b.value) - Math.abs(a.value),
  name: (a, b) => a.name.localeCompare(b.name),
  oldest: (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity),
  newest: (a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity),
};
const KEYS = ["mark", "title", "data", "groups", "rest_of", "columns", "measure", "sort", "top", "running", "highlight", "notes"];
/** These can't be put beside other data: their rows are no places. */
const ALONE = ["kinds", "ages", "months", "changes"];

async function panel(p, ask, { scan_id, now }, problems) {
  const mark = p.mark;
  const wrong = (text) => void problems.push(text);
  if (!MARKS.includes(mark)) return wrong(`mark ${JSON.stringify(mark)}: use ${MARKS.join(", ")}`);
  const odd = Object.keys(p).filter((k) => !KEYS.includes(k));
  if (odd.length) return wrong(`a panel takes no ${odd.join(", ")}`);
  const data = list(p.data).filter((d) => d && typeof d === "object");
  if (!data.length) return wrong("a panel needs data");
  if (data.length > MOST.sources) return wrong(`at most ${MOST.sources} sources in a panel`);
  const alone = data.find((d) => ALONE.includes(d.from));
  if (alone && data.length > 1) return wrong(`${alone.from} can't be put together with other data: use a panel for each`);
  if (mark !== "waterfall" && data.some((d) => d.minus === true)) return wrong("minus is for waterfall");
  const measure = p.measure === "files" ? "files" : "size";
  const got = [];
  for (const d of data) {
    try {
      got.push({ d, ...(await source(d, ask, { measure, scan_id, now })) });
    } catch (e) {
      if (e?.name === "AbortError") throw e;
      wrong(`data ${JSON.stringify(d.from)}${d.path ? ` of ${JSON.stringify(d.path)}` : ""}: ${e.message}`);
    }
  }
  if (got.length < data.length) return;
  const one = got.length === 1 ? got[0] : null;
  const change = !!one?.change;
  const out = { mark, title: words(p.title), measure: change ? "change" : measure, ...(one?.axis && { axis: one.axis }), from: got.map((g) => ({ from: g.d.from, path: g.under, ...(g.d.query && { query: words(g.d.query, 200) }) })), grouped: false, estimated: false };
  const groups = list(p.groups).filter((g) => g && words(g.name) && list(g.match).length).slice(0, MOST.groups);
  const restOf = typeof p.rest_of === "string";
  let rows = got.flatMap((g) => g.rows);

  // an estimate is nobody's measurement: it stands by itself
  if (rows.some((r) => r.est)) {
    if (mark !== "bars" || groups.length || restOf) return wrong("an estimate stands only in bars, by itself: it goes into no sum, group or rest");
    out.estimated = true;
  }

  if (mark === "waterfall" && !change) {
    rows = taken(got, wrong);
    if (!rows) return;
  } else if (rows.every((r) => r.path || r.parts || r.query || r.est) && !out.axis) {
    // the same place twice is one row; and where rows are added up, one inside another is no row either
    const adds = ["strip", "tree"].includes(mark) || groups.length || restOf;
    const seen = new Set();
    rows = rows.filter((r) => !r.path || (!seen.has(flat(r.path)) && seen.add(flat(r.path))));
    if (adds) {
      const listed = new Set(once(rows.filter((r) => r.path)));
      const totals = rows.filter((r) => !r.path || r.chosen || listed.has(r)); // (what was chosen by name isn't dropped without a word)
      const loose = totals.find((r) => !r.parts);
      if (loose && totals.length > 1) return wrong(`${JSON.stringify(loose.query)} matches too many files to tell whether one of them would count twice: use folders (paths), or bars`);
      if (!loose && !apart(totals)) return wrong("some of these lie inside others and would count twice: choose folders that don't");
      rows = totals;
    }
  }
  const sure = !out.estimated && apart(rows);
  out.total = one ? (one.total ?? rows[0]?.value) : sure ? sum(rows) : undefined;

  if (restOf) {
    if (!got.every((g) => g.d.from === "total") || !["strip", "bars", "tree"].includes(mark)) return wrong("rest_of goes with totals, in a strip, bars or tree");
    const whole = await ask("describe", { path: words(p.rest_of, 4096) || undefined, top: 1 }).catch((e) => ({ error: e.message }));
    if (whole.error) return wrong(`rest_of: ${whole.error}`);
    const stray = rows.flatMap((r) => r.parts ?? []).find((x) => !within(x.path, whole.path) && !samePath(x.path, whole.path));
    if (stray) return wrong(`${JSON.stringify(stray.path)} is not in ${JSON.stringify(whole.path)}, which rest_of names`);
    out.total = (measure === "files" ? whole.files : whole.size_on_disk) ?? 0;
    out.from.push({ from: "rest", path: whole.path });
  }

  if (groups.length) {
    if (rows.some((r) => !r.path)) return wrong("only files and folders can be grouped: children, files, matches or cleanup");
    if (one && one.count > rows.length) out.cut = { shown: rows.length, of: one.count, grouped: true };
    const used = new Set();
    const all = rows;
    rows = groups.map((g) => {
      const match = list(g.match).filter((m) => typeof m === "string" && m).slice(0, 200);
      const mine = all.filter((r) => !used.has(r) && match.some((m) => belongs(r, m)));
      mine.forEach((r) => used.add(r));
      return { name: words(g.name, 60), named: true, value: sum(mine), group: true, scan: scan_id, parts: mine.flatMap((r) => r.parts).sort((a, b) => b.value - a.value) };
    });
    const none = rows.filter((r) => !r.parts.length).map((r) => r.name);
    if (none.length) return wrong(`nothing in the data belongs to ${none.map((x) => JSON.stringify(x)).join(", ")}: match takes paths as they were given, or name patterns`);
  }
  out.grouped = rows.some((r) => r.group);

  if (mark === "scatter") {
    const all = rows.filter((r) => r.at && r.value > 0).sort(SORT.largest);
    rows = all.slice(0, MOST.dots);
    if (rows.length < 3) return wrong("scatter needs single files with their dates: files or matches");
    const of = one?.count ?? all.length;
    if (of > rows.length) out.cut = { shown: rows.length, of };
  } else if (mark === "line" || mark === "area") {
    if (out.axis !== "time") return wrong(`${mark} shows time: use one source, months`);
    if (p.running === true) {
      let n = one.before ?? 0;
      rows = rows.map((r) => ({ ...r, value: (n += r.value) }));
      out.running = true;
    }
  } else if (mark === "waterfall") {
    if (change) {
      const moved = rows.sort(SORT.largest);
      const other = one.total - sum(moved.slice(0, 8));
      rows = [{ name: t("以前"), value: one.was, stand: true }, ...moved.slice(0, 8), ...(other ? [{ name: t("其余"), value: other }] : []), { name: t("现在"), value: one.was + one.total, stand: true }];
    }
    let level = 0;
    rows = rows.map((r) => {
      const from = r.stand ? 0 : level;
      level = r.stand ? r.value : level + r.value;
      return { ...r, from, end: level };
    });
    delete out.total;
  } else {
    // (a month in which nothing happened is part of the time that is shown, but not before the first)
    const first = rows.findIndex((r) => r.value);
    rows = out.axis === "time" ? rows.slice(Math.max(0, first)) : rows.filter((r) => r.value);
    const chosen = got.every((g) => ["total", "estimate"].includes(g.d.from)); // (one by one: none is dropped)
    const sort = p.sort ?? (out.axis || (chosen && !restOf) ? "as_given" : "largest");
    if (SORT[sort]) rows.sort(SORT[sort]);
    const most = Math.min(Number.isInteger(p.top) && p.top > 0 ? p.top : 10, { strip: 8, heat: 8, tree: 24 }[mark] ?? MOST.rows);
    const of = Math.max(rows.length, (!groups.length && one?.count) || 0);
    if (!out.axis && !chosen) rows = rows.slice(0, mark === "heat" && p.columns === "ages" ? Math.min(6, most) : most);
    const rest = out.total != null && mark !== "heat" ? out.total - sum(rows) : 0;
    // (a byte or two of rounding is no rest)
    if (change ? of > rows.length && rest : rest > out.total / 2000) out.rest = { value: rest };
    else if (of > rows.length && !groups.length) out.cut = { shown: rows.length, of };
    if (mark !== "bars" && rows.some((r) => r.value < 0)) return wrong(`${mark} can't show what got smaller: use bars or waterfall`);
  }
  if (rows.length < (mark === "bars" ? 1 : 2)) return wrong("there is not enough in it to draw");

  // in the colours of the map: a file's class, of a folder what most of it is
  if (mark === "tree" && rows.every((r) => r.path || r.id)) {
    try {
      const kinds = await each(rows, async (r) => {
        if (r.id) return r.id;
        const said = await ask("describe", { path: r.path, top: 1 });
        return said.class ?? said.by_class?.[0]?.class;
      });
      rows = rows.map((r, i) => ({ ...r, kind: kinds[i] ?? "other" }));
      out.kinds = [...new Set(rows.map((r) => r.kind))];
    } catch (e) {
      if (e?.name === "AbortError") throw e; // (else it stays in one colour)
    }
  }

  if (mark === "heat") {
    if (rows.some((r) => !r.path)) return wrong("heat needs folders as rows: children, cleanup or total, without groups");
    const kinds = p.columns !== "ages";
    const cells = await each(rows, async (r) => {
      const said = await ask("describe", { path: r.path, top: 1 });
      if (kinds) return new Map((said.by_class ?? (said.class ? [{ class: said.class, size_on_disk: said.size_on_disk, files: 1 }] : [])).map((x) => [x.class, measure === "files" ? (x.files ?? 0) : x.size_on_disk]));
      const past = await each(AGES, async (days) => {
        const f = await ask("find", { path: r.path, query: `m>${days}d`, limit: 1 });
        return (measure === "files" ? f.matching_files : f.matching_size_on_disk) ?? 0;
      }, 2);
      return new Map([r.value, ...past].map((v, i) => [String(i), Math.max(0, v - (past[i] ?? 0))]));
    }, 2);
    const ids = kinds ? [...new Set(cells.flatMap((c) => [...c.keys()]))].map((id) => [id, sum(cells.map((c) => ({ value: c.get(id) })))]).sort((a, b) => b[1] - a[1]).map(([id]) => id) : SPAN_NAMES.map((_, i) => String(i));
    if (!kinds) out.spans = true;
    else if (ids.length > 6) out.columns_of = ids.length;
    ids.length = Math.min(ids.length, 6);
    out.columns = ids.map((id) => (kinds ? (CLASS_NAMES[id]?.() ?? id) : SPAN_NAMES[id]()));
    rows = rows.map((r, i) => ({ ...r, cells: ids.map((id) => cells[i].get(id) ?? 0) }));
    delete out.total;
  }

  const find = (name) => rows.find((r) => r.name === name || (r.path && typeof name === "string" && (samePath(name, r.path) || lastOf(r.path) === name)));
  const there = () => rows.slice(0, 12).map((x) => JSON.stringify(x.name)).join(", ");
  for (const name of list(p.highlight).filter((x) => typeof x === "string").slice(0, 8)) {
    const r = find(name);
    if (r) r.on = true;
    else wrong(`highlight ${JSON.stringify(name)}: no such row; there are ${there()}`);
  }
  for (const n of list(p.notes).slice(0, 4)) {
    const r = find(n?.at);
    if (r) r.say = words(n.text, 60);
    else wrong(`note at ${JSON.stringify(n?.at)}: no such row; there are ${there()}`);
  }
  // what is kept with the conversation: of a group its largest, and how many there are
  out.rows = rows.map(({ parts, places, chosen: _, ...r }) => {
    const all = r.group || r.query ? (parts ?? places ?? []) : [];
    return { ...r, ...(all.length && { members: all.slice(0, KEPT), count: r.count ?? all.length }) };
  });
  for (const text of [out.title, ...out.rows.flatMap((r) => [r.say, r.named && !r.query && r.name])]) if (text) check(text, [out], problems);
  return out;
}

/** The rows of a waterfall: a folder, what is taken away from it, and what is left; null when that is
 *  no such thing. */
function taken(got, wrong) {
  const [first, ...others] = got;
  const start = first.rows[0];
  if (first.d.from !== "total" || !start.path || first.d.minus === true) return wrong("waterfall starts with a total of one folder");
  if (!others.length || others.some((g) => g.d.minus !== true)) return wrong("after the start, waterfall takes only what is taken away: set minus");
  let away = others.flatMap((g) => g.rows).sort((a, b) => (a.named || b.named ? 0 : b.value - a.value));
  const loose = away.find((r) => !r.parts);
  if (loose && away.length > 1) return wrong(`${JSON.stringify(loose.query)} matches too many files to tell whether one of them is taken away twice: use folders (paths)`);
  const places = loose ? [{ path: others[0].under }] : away.flatMap((r) => r.parts);
  const stray = places.find((x) => !within(x.path, start.path) && !samePath(x.path, start.path));
  if (stray) return wrong(`${JSON.stringify(stray.path)} is not in ${JSON.stringify(start.path)}, so it can't be taken away from it`);
  if (!loose && !apart(away)) return wrong("some of what is taken away lies inside other things that are: it would count twice");
  if (away.length > 10) {
    const more = away.slice(9);
    away = [...away.slice(0, 9), { name: t("其余"), value: sum(more), group: true, scan: more[0].scan, parts: more.flatMap((r) => r.parts).sort((a, b) => b.value - a.value) }];
  }
  const left = start.value - sum(away);
  if (left < 0) return wrong("more is taken away than there is");
  return [{ ...start, stand: true }, ...away.map((r) => ({ ...r, value: -r.value })), { name: t("剩下"), value: left, stand: true }];
}

/** A design with its numbers. Fails with every reason at once, for the model to do better. */
export async function design(args, { signal, now = Date.now() / 1000 } = {}) {
  const problems = [];
  const odd = Object.keys(args).filter((k) => !["scan_id", "title", "panels"].includes(k));
  const panels = list(args.panels).filter((p) => p && typeof p === "object");
  const title = words(args.title);
  if (odd.length) problems.push(`${DESIGN} takes no ${odd.join(", ")}`);
  if (!title) problems.push("a title is missing");
  if (!panels.length || panels.length > MOST.panels) problems.push(`1 to ${MOST.panels} panels`);
  if (typeof args.scan_id !== "string" || !args.scan_id) problems.push("scan_id is missing");
  if (problems.length) throw new Error(problems.join("; "));
  const ask = asker(args.scan_id, signal);
  const out = [];
  for (const p of panels) out.push(await panel(p, ask, { scan_id: args.scan_id, now }, problems));
  signal?.throwIfAborted();
  check(title, out.filter(Boolean), problems); // (with what else is wrong: the model hears it all at once)
  if (problems.length) throw new Error([...new Set(problems)].slice(0, 6).join("; "));
  const said = [title, ...out.flatMap((p) => [p.title, ...p.rows.flatMap((r) => [r.say, r.named && r.name])])].filter(Boolean);
  return { kind: "design", title, scan: args.scan_id, panels: out, words: said };
}

/** Whether a chart that was kept can be drawn: it comes back from the disk. */
export const sound = (c) =>
  typeof c?.title === "string" &&
  Array.isArray(c.panels) &&
  c.panels.every((p) => MARKS.includes(p?.mark) && Array.isArray(p.from) && Array.isArray(p.rows) && p.rows.length > 0 && p.rows.every((r) => typeof r?.name === "string" && Number.isFinite(r.value) && (p.mark !== "heat" || (Array.isArray(r.cells) && r.cells.length === p.columns?.length)) && (r.members === undefined || (Array.isArray(r.members) && r.members.every((m) => typeof m?.path === "string")))));

/** The plain chart that comes closest to a design that can't be drawn: arguments for `chart`. */
export function plainer(args) {
  const d = list(list(args.panels)[0]?.data)[0] ?? {};
  const more = { scan_id: args.scan_id, ...(typeof d.path === "string" && d.path && { path: d.path }) };
  if (d.from === "files") return { kind: "ranking", of: "files", ...more };
  if (d.from === "cleanup") return { kind: "ranking", of: "cleanup", ...more };
  if (d.from === "kinds") return { kind: "types", ...more };
  if (d.from === "ages" || (d.from === "months" && !d.query)) return { kind: "age", ...more };
  if (d.from === "changes" && d.older_scan_id) return { kind: "changes", older_scan_id: d.older_scan_id, ...more };
  if (typeof d.query === "string" && d.query) return { kind: "ranking", query: d.query, ...more };
  return { kind: "share", ...more };
}

// ------------------------------------------------------------------ in words

const count = (n) => Math.round(n).toLocaleString("en-US");
/** A number of a panel, as it is written. */
export const amount = (p, value, stand = false) => (stand && p.measure !== "files" ? size(value) : p.measure === "change" ? signed(value) : p.measure === "files" ? t("{n} 个文件", { n: count(value) }) : value < 0 ? signed(value) : size(value));

const written = (p, r) => (r.est ? t("约 {size}（模型估的）", { size: amount(p, r.value) }) : amount(p, r.value, r.stand));

/** The end of a path; `more`: with the folder it is in, where the names alone are alike. */
const short = (path, more) => path.split(onWindows(path) ? /[\\/]+/ : /\/+/).filter(Boolean).slice(more ? -2 : -1).join(onWindows(path) ? "\\" : "/") || path;

/** What a row really is, where the model gave it a name or put it together: "" when its name says it. */
export function trueOf(r) {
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

/** Where a panel's rows are from, in the plugin's words. */
export function fromOf(p) {
  const words = {
    children: (f) => t("{folder} 里的每一项", f),
    files: (f) => t("{folder} 里最大的文件", f),
    matches: (f) => t("{folder} 里符合过滤式「{query}」的", f),
    cleanup: (f) => t("{folder} 里认得出、能清理的", f),
    kinds: (f) => t("{folder}，按类别", f),
    ages: (f) => t("{folder}，按多久没改过", f),
    months: (f) => (f.query ? t("{folder} 里符合过滤式「{query}」的，按最后修改的时间", f) : t("{folder}，按最后修改的时间", f)),
    changes: (f) => t("{folder}，和以前的一次扫描比", f),
    rest: (f) => t("「其余」是 {folder} 里剩下的", f),
  };
  const all = p.from.filter((f) => words[f.from]).map((f) => words[f.from]({ folder: f.path ?? "", query: f.query ?? "" }));
  return [...new Set(all)].slice(0, 6).join(t("；"));
}

/** What a panel leaves out, or "". */
export function cutOf(p) {
  const out = [];
  if (p.cut) out.push(p.cut.grouped ? t("只有最大的 {n} 项分了组，一共 {m} 项。", { n: count(p.cut.shown), m: count(p.cut.of) }) : t("只画了最大的 {n} 项，另外 {m} 项没有画。", { n: count(p.cut.shown), m: count(p.cut.of - p.cut.shown) }));
  if (p.columns_of) out.push(t("只列了最多的 {n} 类，一共 {m} 类。", { n: p.columns.length, m: p.columns_of }));
  return out.join("");
}

/** The rows of a panel with what stands beside them: `{ name, value, share, row? }`. */
export function linesOfPanel(p) {
  const whole = p.total > 0 && !p.estimated && p.measure !== "change" && (["strip", "tree"].includes(p.mark) || p.rest || p.axis === "span" || p.axis === "time" || p.from[0]?.from === "kinds") && !p.running;
  const share = (v) => (whole ? percent(v, p.total) : "");
  const out = p.rows.map((r) => ({ name: r.name, value: written(p, r), share: share(r.value), row: r }));
  if (p.rest) out.push({ name: p.grouped && p.mark !== "waterfall" && !p.from.some((f) => f.from === "rest") ? t("没有分进去的") : t("其余"), value: amount(p, p.rest.value), share: share(p.rest.value) });
  return out;
}

/** What is said under a chart about what in it is not the program's. */
export function madeBy(c) {
  const out = [];
  if (c.panels.some((p) => p.grouped)) out.push(t("分组是模型分的。"));
  if (c.panels.some((p) => p.estimated)) out.push(t("斜纹的是模型估的，不是 SpaceKnife 量的，没有算进别的数里。"));
  out.push(t("标题、名字和说明是模型写的，数字来自扫描。"));
  return out.join("");
}

export function designToModel(c) {
  return JSON.stringify({
    shown: true,
    note: "The user sees this chart here, with all of these numbers. Say what it means; don't list them again.",
    title: c.title,
    panels: c.panels.map((p) => ({
      mark: p.mark,
      ...(p.title && { title: p.title }),
      ...(p.mark !== "scatter" && p.total != null && { total: amount(p, p.total) }),
      ...(cutOf(p) && { left_out: cutOf(p) }),
      ...(p.columns && { columns: p.columns }),
      rows: linesOfPanel(p).slice(0, 26).map((l) => [(!l.row?.named && l.row?.path) || l.name, l.value, ...(l.share ? [l.share] : []), ...(l.row?.cells ? l.row.cells.map((v) => amount(p, v)) : [])]),
      ...(p.rows.length > 26 && { more_rows: p.rows.length - 26 }),
    })),
  });
}

export const designText = (c) =>
  [`[${c.title}]`, ...c.panels.flatMap((p) => [...(p.title ? [p.title] : []), fromOf(p), ...linesOfPanel(p).slice(0, 40).map((l) => `  ${l.value.padStart(9)}  ${l.share.padStart(4)}  ${l.row?.named || !l.row?.path ? `${l.name}${l.row && trueOf(l.row) ? `（${trueOf(l.row)}）` : ""}` : l.row.path}${l.row?.cells ? `  (${p.columns.map((n, i) => `${n} ${amount(p, l.row.cells[i])}`).join(", ")})` : ""}`), cutOf(p)].filter(Boolean)), madeBy(c)].join("\n");
