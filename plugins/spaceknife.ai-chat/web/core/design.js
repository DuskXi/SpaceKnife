// Charts a model designs itself: it describes them (`designTool`), as in a very small Vega-Lite, and
// never draws. Which numbers there are, it only says by where they come from: the plugin asks the
// program for them (`design`), sorts, adds up and groups them as it was told, and ui/design.js draws
// the result. What is the model's own in it is said on the chart: its groups, its estimates, its words.
//
//   { kind: "design", title, scan, panels, words }
//     words: every text in it that the model wrote (doubt.js reads them)
//   panel: { mark, title, note, measure, axis, rows, total, rest?, columns?, grouped, estimated }
//     measure: "size", "files" or "change"; axis: "time" when the rows are spans of time
//     rows: { name, path?, scan?, value, was?, files?, at?, id?, note?, est?, on?, say?, members?, cells? }
//       at: when it was last changed, in seconds; est: the model's estimate; on: to stand out; say: a
//       note at it; members: what a group is made of; cells: one number for each column

import { size, t } from "./i18n.js";
import { flat, nameOf as lastOf, onWindows, samePath, within } from "./paths.js";
import { inside, percent, signed, CLASS_NAMES, SPAN_NAMES, AGES } from "./charts.js";

export const DESIGN = "design_chart";

export const MARKS = ["bars", "strip", "line", "area", "scatter", "tree", "heat", "waterfall"];
const FROM = ["children", "files", "matches", "cleanup", "kinds", "ages", "months", "changes", "total", "estimate"];
/** Limits of one chart: what a narrow panel can hold, and what the program is asked for it. */
const MOST = { panels: 4, sources: 12, groups: 12, rows: 24, dots: 300, asks: 60, text: 90 };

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
            mark: { type: "string", enum: MARKS, description: "bars: compare amounts. strip: parts of a whole, up to 8. tree: parts of a whole, more of them. line or area: over time. scatter: single files by age and size. heat: a table of rows by `columns`. waterfall: a start, what is added or taken away, and what is left" },
            title: { type: "string", description: "Only with several panels" },
            data: {
              type: "array",
              description: "Where the rows come from; several are put together in this order",
              items: {
                type: "object",
                required: ["from"],
                properties: {
                  from: { type: "string", enum: FROM, description: "children: what is directly in the folder. files: its largest files. matches: files that match `query`. cleanup: what SpaceKnife knows how to clean. kinds: by kind of file. ages: by how long ago files were changed. months: how much was last changed in each `step`, for line and area. changes: against `older_scan_id`. total: one row, the size of the folder, of several `paths` together, or of all that matches `query` in it. estimate: one row with your own estimate, drawn as such" },
                  path: { type: "string", description: "The folder; without it the top of the scan" },
                  paths: { type: "array", items: { type: "string" }, description: "For total: several folders or files as one row, such as all that belongs to one purpose" },
                  query: { type: "string", description: "For matches, months and total: as for `find`" },
                  name: { type: "string", description: "For total and estimate: what the row is called" },
                  older_scan_id: { type: "string", description: "For changes" },
                  step: { type: "string", enum: ["month", "quarter", "year"], description: "For months" },
                  minus: { type: "boolean", description: "For waterfall: taken away from what stands before it" },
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
            top: { type: "integer", description: "Keep this many rows, 1 to 24; the rest is one row" },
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

/** Folders that are to be added up: none may lie in another, or that would count twice. */
function apart(paths) {
  for (const a of paths) for (const b of paths) if (a !== b && within(a, b)) throw new Error(`${JSON.stringify(a)} is inside ${JSON.stringify(b)}: it would count twice`);
}

/** One source → `{ rows, total, axis?, under }`; `total`: of the whole, also of what is not in `rows`. */
async function source(d, ask, { measure, scan_id, now }) {
  const path = words(d.path, 4096) || undefined;
  const query = words(d.query, 1000);
  const files = measure === "files";
  const row = (under) => (i) => ({ name: inside(i.path ?? i.name, under), path: i.path, scan: scan_id, value: files ? (i.files ?? 1) : (i.size_on_disk ?? 0), at: seconds(i.modified) });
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
    return { rows: (said.items ?? []).map(row(said.folder?.path)), total: files ? (said.folder?.files ?? 0) : (said.folder?.size_on_disk ?? 0), under: said.folder?.path };
  }
  if (d.from === "files") {
    const said = await folder();
    return { rows: (said.largest_files ?? []).map(row(said.path)), total: files ? said.files : said.size_on_disk, under: said.path };
  }
  if (d.from === "matches") {
    if (!query) throw new Error("matches needs a query");
    const said = await ask("find", { path, query, limit: 500 });
    return { rows: (said.results ?? []).map(row(said.under)), total: files ? said.matching_files : said.matching_size_on_disk, under: said.under };
  }
  if (d.from === "cleanup") {
    const said = await ask("cleanup_candidates", { path, limit: 200 });
    const rows = (said.candidates ?? []).map((c) => ({ ...row(said.under)(c), note: c.from_extension_pack ? t("扩展包「{name}」说是「{what}」", { name: c.from_extension_pack, what: c.what }) : c.what }));
    return { rows, total: files ? sum(rows) : said.size_on_disk, under: said.under };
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
    if (query) throw new Error("total takes a query or paths, not both");
    const paths = [...new Set(list(d.paths).filter((x) => typeof x === "string" && x).slice(0, 30))];
    const parts = await each(paths, (x) => ask("describe", { path: x, top: 1 }));
    apart(parts.map((x) => x.path));
    const value = parts.reduce((n, x) => n + (files ? (x.files ?? 1) : (x.size_on_disk ?? 0)), 0);
    return { rows: [{ name: words(d.name, 60) || lastOf(parts[0].path), named: true, value, scan: scan_id, count: parts.length, group: true, members: parts.map((x) => x.path), ...(parts.length === 1 && { path: parts[0].path }) }], total: value };
  }
  if (d.from === "total") {
    const said = query ? await ask("find", { path, query, limit: 1 }) : await folder();
    const value = query ? (files ? said.matching_files : said.matching_size_on_disk) : files ? said.files : said.size_on_disk;
    return { rows: [{ name: words(d.name, 60) || (query ? query : lastOf(said.path)), named: !!words(d.name, 60), ...(!query && { path: said.path, scan: scan_id }), value: value ?? 0 }], total: value ?? 0, under: said.path ?? said.under };
  }
  if (d.from === "estimate") {
    if (!(d.bytes >= 0) || d.bytes > 1e18) throw new Error("estimate needs bytes, your estimate as a number");
    if (files) throw new Error("estimate gives a size, not a number of files");
    if (!words(d.name, 60)) throw new Error("estimate needs a name");
    return { rows: [{ name: words(d.name, 60), named: true, value: d.bytes, est: true }], total: d.bytes };
  }
  throw new Error(`from ${JSON.stringify(d.from)}: use ${FROM.join(", ")}`);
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

/** What a chart says of itself, checked against its numbers: a size or a share that the model wrote and
 *  that is nowhere in the chart is refused. */
function check(text, panel, problems) {
  const k = { tb: 4, tib: 4, gb: 3, gib: 3, mb: 2, mib: 2, kb: 1, kib: 1 };
  for (const [all, number, unit] of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|%|％)/gi)) {
    const n = Number(number.replaceAll(",", ""));
    const room = Math.max(0.5 * 10 ** -(number.split(".")[1]?.length ?? 0), n * 0.01) + 1e-9;
    const on = panel.rows.filter((r) => r.on);
    const values = [panel.total, sum(on), panel.rest?.value, ...panel.rows.flatMap((r) => [r.value, r.was, r.end])].filter((v) => v != null).map(Math.abs);
    const ok = values.some((v) => Math.abs((unit === "%" || unit === "％" ? (panel.total ? (100 * v) / Math.abs(panel.total) : -1) : v / 1024 ** k[unit.toLowerCase()]) - n) <= room);
    if (!ok) problems.push(`${JSON.stringify(all)} in ${JSON.stringify(text)} is no number of this chart: leave numbers out of titles and notes, the chart shows them`);
  }
}

const SORT = {
  largest: (a, b) => Math.abs(b.value) - Math.abs(a.value),
  name: (a, b) => a.name.localeCompare(b.name),
  oldest: (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity),
  newest: (a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity),
};

async function panel(p, ask, { scan_id, now }, problems) {
  const mark = p?.mark;
  const wrong = (text) => void problems.push(text);
  if (!MARKS.includes(mark)) return void wrong(`mark ${JSON.stringify(mark)}: use ${MARKS.join(", ")}`);
  const data = list(p.data).filter((d) => d && typeof d === "object");
  if (!data.length) return void wrong("a panel needs data");
  if (data.length > MOST.sources) return void wrong(`at most ${MOST.sources} sources in a panel`);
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
  const change = got.every((g) => g.change);
  if (!change && got.some((g) => g.change) && mark !== "waterfall") return void wrong("changes can't stand beside other data");
  let rows = got.flatMap((g) => g.rows.map((r) => ({ ...r, ...(g.d.minus === true && { value: -Math.abs(r.value) }) })));
  const out = { mark, title: words(p.title), measure: change ? "change" : measure, ...(one?.axis && { axis: one.axis }), total: one ? one.total : sum(rows), grouped: rows.some((r) => r.group), estimated: rows.some((r) => r.est) };

  // what stands beside each other as parts of one whole
  const totals = got.length > 1 && got.every((g) => ["total", "estimate"].includes(g.d.from));
  if (totals && mark !== "bars") {
    const minus = mark === "waterfall";
    try {
      apart(rows.filter((r) => !minus || r.value < 0).flatMap((r) => r.members ?? [r.path]).filter(Boolean));
    } catch (e) {
      return void wrong(e.message);
    }
  }
  if (typeof p.rest_of === "string") {
    if (!totals || mark === "waterfall") return void wrong("rest_of goes with several totals, in a strip, bars or tree");
    const whole = await ask("describe", { path: words(p.rest_of, 4096) || undefined, top: 1 }).catch((e) => ({ error: e.message }));
    if (whole.error) return void wrong(`rest_of: ${whole.error}`);
    out.total = (measure === "files" ? whole.files : whole.size_on_disk) ?? 0;
    if (sum(rows) > out.total * 1.001) return void wrong("the rows are more than what they are parts of: something counts twice, or lies elsewhere");
    out.parts = true;
  }

  const groups = list(p.groups).filter((g) => g && words(g.name) && list(g.match).length).slice(0, MOST.groups);
  if (groups.length) {
    if (out.axis) return void wrong("spans of time can't be grouped");
    const taken = new Set();
    rows = groups.map((g) => {
      const match = list(g.match).filter((m) => typeof m === "string" && m).slice(0, 200);
      const mine = rows.filter((r) => !taken.has(r) && match.some((m) => belongs(r, m)));
      mine.forEach((r) => taken.add(r));
      return { name: words(g.name, 60), named: true, value: sum(mine), group: true, count: mine.length, scan: scan_id, members: mine.slice(0, 40).map((r) => r.path).filter(Boolean), ...(mine.some((r) => r.est) && { est: true }), ...(mine.length === 1 && mine[0].path && { path: mine[0].path }) };
    });
    const none = rows.filter((r) => !r.count).map((r) => r.name);
    if (none.length) return void wrong(`nothing in the data belongs to ${none.map((x) => JSON.stringify(x)).join(", ")}: match takes paths as they were given, or name patterns`);
    out.grouped = true;
  }

  if (mark === "scatter") {
    rows = rows.filter((r) => r.at && r.value > 0).sort(SORT.largest).slice(0, MOST.dots);
    if (rows.length < 3) return void wrong("scatter needs single files with their dates: files or matches");
  } else if (mark === "line" || mark === "area") {
    if (out.axis !== "time") return void wrong(`${mark} shows time: use one source, months`);
    if (p.running === true) {
      let n = one.before ?? 0;
      rows = rows.map((r) => ({ ...r, value: (n += r.value) }));
      out.running = true;
    }
  } else if (mark === "waterfall") {
    if (one?.change) {
      const moved = rows.sort(SORT.largest);
      const kept = moved.slice(0, 8);
      const other = sum(moved.slice(8));
      rows = [{ name: t("以前"), value: one.was, stand: true }, ...kept, ...(other ? [{ name: t("其余"), value: other }] : []), { name: t("现在"), value: one.was + one.total, stand: true }];
    } else {
      if (rows.length < 2 || rows.length > 12) return void wrong("waterfall takes 2 to 12 rows: first the start (total), then what is added or taken away (minus)");
      const left = sum(rows);
      if (left < 0) return void wrong("more is taken away than there was: the start must contain what is taken away");
      rows = [{ ...rows[0], stand: true }, ...rows.slice(1), { name: t("剩下"), value: left, stand: true, ...(out.estimated && { est: true }) }];
    }
    let level = 0;
    rows = rows.map((r) => {
      const from = r.stand ? 0 : level;
      level = r.stand ? r.value : level + r.value;
      return { ...r, from, end: level };
    });
    out.total = rows[0].value;
  } else {
    // (a month in which nothing happened is part of the time that is shown, but not before the first)
    const first = rows.findIndex((r) => r.value);
    rows = out.axis === "time" ? rows.slice(Math.max(0, first)) : rows.filter((r) => r.value);
    const sort = p.sort ?? (out.axis || !(one || out.parts) ? "as_given" : "largest");
    if (SORT[sort]) rows.sort(SORT[sort]);
    const most = Math.min(Number.isInteger(p.top) && p.top > 0 ? p.top : 10, { strip: 8, heat: 8, tree: 24 }[mark] ?? MOST.rows);
    // (totals were chosen one by one: none is dropped without a word)
    if (!out.axis && !totals) rows = rows.slice(0, most);
    if ((one || groups.length || out.parts) && !change) {
      const rest = (one ? one.total : out.parts ? out.total : sum(got, "total")) - sum(rows);
      // (a byte or two of rounding is no rest)
      if (rest > Math.abs(out.total) / 2000) out.rest = { value: rest };
    }
    if (mark !== "bars" && rows.some((r) => r.value < 0)) return void wrong(`${mark} can't show what got smaller: use bars or waterfall`);
  }
  if (rows.length < (mark === "bars" ? 1 : 2)) return void wrong("there is not enough in it to draw");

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
    if (rows.some((r) => !r.path)) return void wrong("heat needs folders as rows: children, cleanup or total, without groups");
    const kinds = p.columns !== "ages";
    if (!kinds) rows = rows.slice(0, 6);
    const cells = await each(rows, async (r) => {
      const said = await ask("describe", { path: r.path, top: 1 });
      if (kinds) return new Map((said.by_class ?? []).map((x) => [x.class, measure === "files" ? (x.files ?? 0) : x.size_on_disk]));
      const past = await each(AGES, async (days) => {
        const f = await ask("find", { path: r.path, query: `m>${days}d`, limit: 1 });
        return (measure === "files" ? f.matching_files : f.matching_size_on_disk) ?? 0;
      }, 2);
      return new Map([r.value, ...past].map((v, i) => [String(i), Math.max(0, v - (past[i] ?? 0))]));
    }, 2);
    const ids = kinds ? [...new Set(cells.flatMap((c) => [...c.keys()]))].map((id) => [id, sum(cells.map((c) => ({ value: c.get(id) })))]).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id]) => id) : SPAN_NAMES.map((_, i) => String(i));
    if (!kinds) out.spans = true;
    out.columns = ids.map((id) => (kinds ? (CLASS_NAMES[id]?.() ?? id) : SPAN_NAMES[id]()));
    rows = rows.map((r, i) => ({ ...r, cells: ids.map((id) => cells[i].get(id) ?? 0) }));
    delete out.rest;
  }

  const find = (name) => rows.find((r) => r.name === name || (r.path && (samePath(name, r.path) || lastOf(r.path) === name)));
  for (const name of list(p.highlight).filter((x) => typeof x === "string").slice(0, 8)) {
    const r = find(name);
    if (r) r.on = true;
    else wrong(`highlight ${JSON.stringify(name)}: no such row; there are ${rows.slice(0, 12).map((x) => JSON.stringify(x.name)).join(", ")}`);
  }
  for (const n of list(p.notes).slice(0, 4)) {
    const r = find(n?.at);
    if (r) r.say = words(n.text, 60);
    else wrong(`note at ${JSON.stringify(n?.at)}: no such row; there are ${rows.slice(0, 12).map((x) => JSON.stringify(x.name)).join(", ")}`);
  }
  out.rows = rows;
  for (const text of [out.title, ...rows.flatMap((r) => [r.say, r.named && r.name])]) if (text) check(text, out, problems);
  return out;
}

/** A design with its numbers. Fails with every reason at once, for the model to do better. */
export async function design(args, { signal, now = Date.now() / 1000 } = {}) {
  const problems = [];
  const panels = list(args.panels).filter((p) => p && typeof p === "object");
  const title = words(args.title);
  if (!title) problems.push("a title is missing");
  if (!panels.length || panels.length > MOST.panels) problems.push(`1 to ${MOST.panels} panels`);
  if (typeof args.scan_id !== "string" || !args.scan_id) problems.push("scan_id is missing");
  if (problems.length) throw new Error(problems.join("; "));
  const ask = asker(args.scan_id, signal);
  const out = [];
  for (const p of panels) out.push(await panel(p, ask, { scan_id: args.scan_id, now }, problems));
  signal?.throwIfAborted();
  if (!problems.length) {
    // the title may name a number of any panel
    const misses = out.map((p) => {
      const bad = [];
      check(title, p, bad);
      return bad;
    });
    if (misses.every((b) => b.length)) problems.push(misses[0][0]);
  }
  if (problems.length) throw new Error([...new Set(problems)].slice(0, 6).join("; "));
  const said = [title, ...out.flatMap((p) => [p.title, ...p.rows.flatMap((r) => [r.say, r.named && r.name])])].filter(Boolean);
  return { kind: "design", title, scan: args.scan_id, panels: out, words: said };
}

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

const written = (p, r) => {
  const text = amount(p, r.value, r.stand);
  if (!r.est) return text;
  return r.stand ? t("约 {size}（含模型估的）", { size: text }) : t("约 {size}（模型估的）", { size: text });
};

/** What the model put into a group, for the user to see. */
export function membersOf(r) {
  if (!r?.group || !r.members?.length) return "";
  const last = r.members.map(lastOf);
  // (four files called model.safetensors are told apart by the folder they are in)
  const alike = new Set(last).size < last.length;
  const cut = (path) => path.split(onWindows(path) ? /[\\/]+/ : /\/+/).filter(Boolean).slice(alike ? -2 : -1).join(onWindows(path) ? "\\" : "/");
  const names = r.members.slice(0, 3).map(cut).join(t("、"));
  return r.count > 3 ? t("{names} 等 {n} 项", { names, n: count(r.count) }) : names;
}

/** The rows of a panel with what stands beside them: `{ name, value, share, row? }`. */
export function linesOfPanel(p) {
  const whole = ["strip", "tree", "bars"].includes(p.mark) && p.measure !== "change" && p.rows.every((r) => r.value >= 0) && (p.rest || p.mark !== "bars" || p.axis);
  const share = (v) => (whole ? percent(v, p.total) : "");
  const out = p.rows.map((r) => ({ name: r.name, value: written(p, r), share: share(r.value), row: r }));
  if (p.rest) out.push({ name: p.grouped ? t("没有分进去的") : t("其余"), value: amount(p, p.rest.value), share: share(p.rest.value) });
  return out;
}

/** What is said under a chart about what in it is not the program's. */
export function madeBy(c) {
  const out = [];
  if (c.panels.some((p) => p.grouped)) out.push(t("分组是模型分的。"));
  if (c.panels.some((p) => p.estimated)) out.push(t("斜纹的是模型估的，不是 SpaceKnife 量的。"));
  out.push(c.panels.some((p) => p.estimated) ? t("其余的数字来自扫描，标题和说明是模型写的。") : t("数字来自扫描，标题和说明是模型写的。"));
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
      ...(p.columns && { columns: p.columns }),
      rows: linesOfPanel(p).slice(0, 26).map((l) => [(!l.row?.named && l.row?.path) || l.name, l.value, ...(l.share ? [l.share] : []), ...(l.row?.cells ? l.row.cells.map((v) => amount(p, v)) : [])]),
      ...(p.rows.length > 26 && { more_rows: p.rows.length - 26 }),
    })),
  });
}

export const designText = (c) =>
  [`[${c.title}]`, ...c.panels.flatMap((p) => [...(p.title ? [p.title] : []), ...linesOfPanel(p).slice(0, 40).map((l) => `  ${l.value.padStart(9)}  ${l.share.padStart(4)}  ${l.row?.path ?? l.name}${l.row?.cells ? `  (${p.columns.map((n, i) => `${n} ${amount(p, l.row.cells[i])}`).join(", ")})` : ""}`)]), madeBy(c)].join("\n");
