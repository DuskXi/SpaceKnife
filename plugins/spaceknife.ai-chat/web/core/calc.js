// Sums the model asks for, done by the plugin with the program's numbers (`calc`). A formula refers to data,
// not to numbers somebody copied: `size('D:\a', 'D:\b')`, `files('*.iso in D:\a') / files('D:\a')`. It is
// read by a small parser of its own: there are no loops in it, no names but its functions and earlier
// results, and never more lookups than `ASKS`. Every number has a unit; bytes and counts don't add up. When
// something is counted twice, that is said, with the number without it. A number of the model's own may
// stand in one where the program can't measure: then the result is an estimate, and so is what is worked out
// from that (`own`). It is never mistaken for the program's.

import { asker, once, source } from "./design.js";
import { size } from "./i18n.js";
import { lookFor, isLost } from "./lost.js";
import { nameOf, samePath, winding, within } from "./paths.js";

export const CALC = "calc";
export const calcTool = {
  name: CALC,
  description:
    "Does sums for you, exactly; don't do them yourself. size(…), files(…), cleanup(…) of paths or filters in quotes ('*.iso in D:\\a'; 's2::D:\\a': in scan s2); days('…') since it changed; free('D:'), capacity('D:'). + - * / ( ), sum, avg, min, max, share(part, whole), growth(new, old), names of earlier results. A number of your own (3 GB) makes an estimate.",
  input_schema: {
    type: "object",
    required: ["scan_id", "formulas"],
    properties: {
      scan_id: { type: "string" },
      formulas: { type: "array", items: { type: "string" }, description: "name = formula" },
    },
  },
};

/** At most: so many formulas in a call, characters and steps in one, lookups for all of them. */
const LINES = 12;
const LENGTH = 600;
const STEPS = 120;
const ASKS = 60;

// ------------------------------------------------------------------ reading

// (nothing is escaped in quotes: 'D:\' ends with its separator. A name with one kind of quote goes in the other)
const TOKEN = /\s*(?:(\d+(?:\.\d+)?)(\s*(?:[KMGTkmgt][Ii]?[Bb]|[Bb]ytes?|%)(?![\p{L}\p{N}_]))?|'([^']*)'|"([^"]*)"|([\p{L}_][\p{L}\p{N}_]*)|([-+*/(),×÷−（），]))/uy;
const SAME = { "×": "*", "÷": "/", "−": "-", "（": "(", "）": ")", "，": "," };

function tokens(text) {
  const out = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const from = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) {
      const rest = text.slice(from).trim();
      if (!rest) break;
      throw new Error(/^['"]/.test(rest) ? "a quote is not closed" : `${JSON.stringify(rest.slice(0, 20))} is nothing a formula has`);
    }
    const [, number, unit, one, two, word, sign] = m;
    if (number !== undefined) {
      const u = unit?.trim().toLowerCase();
      if (u === "%") out.push({ type: "number", value: Number(number) / 100 });
      else out.push({ type: "number", value: Number(number) * (u ? 1024 ** Math.max(0, "bkmgt".indexOf(u[0])) : 1), ...(u && { bytes: true }) });
    } else if (one !== undefined || two !== undefined) out.push({ type: "text", value: one ?? two });
    else if (word !== undefined) out.push({ type: "word", value: word });
    else out.push({ type: SAME[sign] ?? sign });
  }
  return out;
}

/** Whether a number is the model's own word about the disk. */
const ownNumber = (t) => !t.none && (!!t.bytes || ![0, 1, 100].includes(t.number));

/** A formula as a tree: `{ do: "+", a, b }`, `{ call, args }`, `{ number }`, `{ text }`, `{ word }`. */
export function parse(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("a formula is missing");
  if (text.length > LENGTH) throw new Error(`a formula has at most ${LENGTH} characters: make several, by name`);
  const all = tokens(text.replace(/^\s*=\s*/, ""));
  if (all.length > STEPS) throw new Error("this formula is too long: make several, by name");
  let i = 0;
  const is = (type) => all[i]?.type === type;
  const must = (type) => {
    if (!is(type)) throw new Error(all[i] ? `${JSON.stringify(type)} is expected before ${JSON.stringify(all[i].value ?? all[i].type)}` : `the formula ends where ${JSON.stringify(type)} is expected`);
    i++;
  };
  // (deep only by its brackets, of which there are at most as many as tokens)
  const sum = () => {
    let a = product();
    while (is("+") || is("-")) a = { do: all[i++].type, a, b: product() };
    return a;
  };
  const product = () => {
    let a = one();
    while (is("*") || is("/")) a = { do: all[i++].type, a, b: one() };
    return a;
  };
  const one = () => {
    const x = all[i];
    if (!x) throw new Error("the formula ends too early");
    i++;
    if (x.type === "-") return { do: "-", a: { number: 0, none: true }, b: one() };
    if (x.type === "number") return { number: x.value, ...(x.bytes && { bytes: true }) };
    if (x.type === "text") return { text: x.value };
    if (x.type === "(") {
      const inside = sum();
      must(")");
      return inside;
    }
    if (x.type !== "word") throw new Error(`${JSON.stringify(x.type)} can't stand there`);
    if (!is("(")) return { word: x.value };
    i++;
    const args = [];
    while (!is(")")) {
      args.push(sum());
      if (!is(")")) must(",");
    }
    i++;
    return { call: x.value.toLowerCase(), args };
  };
  const tree = sum();
  if (i < all.length) throw new Error(`${JSON.stringify(all[i].value ?? all[i].type)} is left over at the end`);
  return tree;
}

// ------------------------------------------------------------------ numbers with units

/** A number: `unit` counts what it is made of (`{ b: 1, n: -1 }`: bytes for each file), `share`: written as a
 *  percentage. `parts`: the places it is the sum of, null when that can't be told or it is no sum. `own`:
 *  there is a number of the model's in it; `data`: something of the scan. `places`: what it is about. */
const num = (value, unit = {}, more = {}) => ({ value, unit, parts: null, own: false, data: false, places: [], ...more });
const KIND = { b: "a size", n: "a number of files", d: "a number of days" };
const kindOf = (u) => {
  const l = Object.entries(u).filter(([, v]) => v);
  if (!l.length) return "a plain number";
  return l.length === 1 && l[0][1] === 1 ? KIND[l[0][0]] : l.map(([k, v]) => `${KIND[k].split(" ").at(-1)}${v === 1 ? "" : `^${v}`}`).join("·");
};
const alike = (a, b) => ["b", "n", "d"].every((k) => (a[k] ?? 0) === (b[k] ?? 0));
const both = (a, b) => ({ own: a.own || b.own, data: a.data || b.data, places: [...new Set([...a.places, ...b.places])].slice(0, 100) });

function add(a, b, sign = 1) {
  if (a.none) return num(-b.value, b.unit, both(a, b));
  if (!alike(a.unit, b.unit)) throw new Error(`${kindOf(a.unit)} and ${kindOf(b.unit)} can't be ${sign > 0 ? "added" : "taken from each other"}`);
  const parts = sign > 0 && a.parts && b.parts ? [...a.parts, ...b.parts] : null;
  return num(a.value + sign * b.value, a.unit, { ...both(a, b), parts, share: a.share && b.share, ...(sign < 0 && a.parts && b.parts && { stray: b.parts.filter((x) => !a.parts.some((y) => samePath(x.path, y.path) || within(x.path, y.path))) }) });
}
function times(a, b) {
  const unit = {};
  for (const k of ["b", "n", "d"]) unit[k] = (a.unit[k] ?? 0) + (b.unit[k] ?? 0);
  if (Object.values(unit).some((v) => Math.abs(v) > 1)) throw new Error(`${kindOf(a.unit)} times ${kindOf(b.unit)} means nothing`);
  return num(a.value * b.value, unit, both(a, b));
}
function over(a, b) {
  if (!b.value) throw new Error("this divides by zero");
  const unit = {};
  for (const k of ["b", "n", "d"]) unit[k] = (a.unit[k] ?? 0) - (b.unit[k] ?? 0);
  // (one kind through the same is a part of it)
  return num(a.value / b.value, unit, { ...both(a, b), share: a.data && b.data && alike(a.unit, b.unit) });
}

/** What of `parts` lies inside another of them: `{ inside: [path in path], value }`, `value` without it. */
function twice(all) {
  const parts = all.map((x) => ({ ...x }));
  const kept = once(parts);
  if (kept.length === parts.length) return null;
  const inside = parts.filter((x) => !kept.includes(x)).map((x) => {
    const around = kept.find((y) => samePath(x.path, y.path)) ?? kept.find((y) => within(x.path, y.path));
    return around && !samePath(x.path, around.path) ? `${x.path} is inside ${around.path}` : `${x.path} is there twice`;
  });
  return { inside: [...new Set(inside)], value: kept.reduce((n, x) => n + x.value, 0) };
}

const whole = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const short = (n) => (Math.abs(n) >= 100 || Number.isInteger(n) ? whole(n) : String(Number(n.toFixed(Math.abs(n) < 1 ? 3 : 2))));
const percent = (n) => `${Number((n * 100).toFixed(Math.abs(n) < 0.1 ? 2 : 1))}%`;
/** A number as it is to be written. */
export function written(x) {
  const [b, n, d] = ["b", "n", "d"].map((k) => x.unit[k] ?? 0);
  if (x.share) return percent(x.value);
  const text = b === 1 ? `${x.value < 0 ? "−" : ""}${size(Math.abs(x.value))}` : short(x.value);
  if (b === 1 && !n && !d) return text;
  const per = [n === -1 && "file", d === -1 && "day"].filter(Boolean);
  const of = b === 1 ? "" : n === 1 ? " files" : d === 1 ? " days" : b === -1 ? " per byte" : "";
  return `${text}${of}${per.length ? ` per ${per.join(" and ")}` : ""}`;
}

// ------------------------------------------------------------------ working out

/** Where a text in a formula points: `{ scan_id, path?, query? }`. */
export function pointsTo(text, scan_id) {
  const [, scan, rest] = /^\s*(?:([\w-]+)::)?(.*?)\s*$/s.exec(text);
  const at = { scan_id: scan ?? scan_id };
  const isPath = (x) => /^(?:[A-Za-z]:(?:[\\/]|$)|~(?:[\\/]|$)|\/|\\\\)/.test(x);
  // (it reads like one place and is another: the other tools don't take these either)
  if (winding(rest)) throw new Error(`write paths exactly as the tools gave them, without "." or ".." on the way: ${JSON.stringify(rest)}`);
  if (isPath(rest)) return { ...at, path: /^[A-Za-z]:$/.test(rest) ? `${rest}\\` : rest };
  const [, query, path] = /^(.*?)\s+in\s+(.+)$/s.exec(rest) ?? [];
  if (path && isPath(path)) return { ...at, query, path };
  if (!rest) throw new Error("an empty text points to nothing");
  if (!/[*?<>;:|\\.]/.test(rest)) throw new Error(`${JSON.stringify(rest)} is no path and no filter: write the whole path as the tools gave it`);
  return { ...at, query: rest };
}

const BY_PLACE = {
  size: "b", bytes: "b", files: "n", file_count: "n", cleanup: "b", days: "d", age: "d", free: "b", capacity: "b", used: "b", total: "b",
};
const LISTS = ["sum", "total", "avg", "average", "mean", "min", "max", "count", "share", "percent", "growth", "diff", "difference"];

/**
 * Works out formulas, each by itself: one that is wrong doesn't stop the others.
 * @param formulas `[{ name, formula }]`
 * @param known results of earlier calls, by name (kept up to date)
 * @returns `[{ name, formula, x?, error?, notes }]`, `x` as `num` gives it
 */
export async function work(formulas, scan_id, { signal, known = new Map(), now = Date.now() / 1000 } = {}) {
  const ask = asker(scan_id, signal, ASKS);
  const said = new Map();
  const notes = [];
  const look = async (place, what) => {
    const right = async (path) => {
      const of = place.scan_id === scan_id ? {} : { scan_id: place.scan_id };
      const there = (p) => ask("describe", { ...of, path: p, top: 1 });
      try {
        return await there(path);
      } catch (e) {
        if (!isLost(e)) throw e;
        const f = await lookFor(path, (name, a) => ask(name, { ...of, ...a }));
        if (!f.path) throw new Error(f.words);
        return there(f.path);
      }
    };
    const { scan_id: scan, path, query } = place;
    const about = path ? await right(path) : null;
    const at = about?.path;
    if (what === "days") {
      if (query) throw new Error("days takes a path");
      const when = Date.parse(about.modified ?? "");
      if (!Number.isFinite(when)) throw new Error(`it isn't known when ${JSON.stringify(at)} was changed`);
      return num(Math.max(0, (now * 1000 - when) / 86_400_000), { d: 1 }, { data: true, places: [at] });
    }
    if (what === "cleanup") {
      if (query) throw new Error("cleanup takes a path");
      const c = await ask("cleanup_candidates", { ...(scan !== scan_id && { scan_id: scan }), ...(at && { path: at }), limit: 200 });
      const own = once((c.candidates ?? []).filter((x) => !x.from_extension_pack));
      if (c.count > (c.candidates ?? []).length) notes.push(`cleanup: only the ${(c.candidates ?? []).length} largest of ${c.count}`);
      const parts = own.map((x) => ({ path: x.path, value: x.size_on_disk ?? 0 }));
      return num(parts.reduce((n, x) => n + x.value, 0), { b: 1 }, { data: true, parts, places: [at ?? c.under].filter(Boolean) });
    }
    const files = what === "n";
    const none = `nothing fits ${JSON.stringify(query)}: masks are for names of files, a folder of that name is '\\name'`;
    if (query) {
      const { rows, under } = await source({ from: "total", query, path: at }, (name, a) => ask(name, { ...(scan !== scan_id && { scan_id: scan }), ...a }), { mark: "bars", measure: files ? "files" : "size", scan_id: scan, now });
      if (!rows[0].count) notes.push(none);
      return num(rows[0].value, files ? { n: 1 } : { b: 1 }, { data: true, parts: rows[0].parts ?? null, places: [under ?? at].filter(Boolean), query });
    }
    const value = files ? (about.files ?? 1) : (about.size_on_disk ?? 0);
    return num(value, files ? { n: 1 } : { b: 1 }, { data: true, parts: [{ path: at, value }], places: [at] });
  };
  const drive = async (text, what) => {
    const { drives = [] } = await ask("list_drives", {});
    const path = pointsTo(text, scan_id).path;
    const d = path && drives.filter((x) => x.total > 0 && (samePath(path, x.path) || within(path, x.path))).sort((a, b) => b.path.length - a.path.length)[0];
    if (!d) throw new Error(`there is no drive ${JSON.stringify(text)}`);
    return num({ free: d.free, used: d.total - d.free }[what] ?? d.total, { b: 1 }, { data: true, places: [d.path] });
  };
  const one = (text, what) => {
    const key = JSON.stringify([text, what]);
    if (!said.has(key)) said.set(key, ["free", "capacity", "used"].includes(what) ? drive(text, what) : look(pointsTo(text, scan_id), what));
    return said.get(key);
  };

  const run = async (t, scope) => {
    // (one, or a hundred for percent, says nothing about the disk)
    if (t.number !== undefined) return num(t.number, t.bytes ? { b: 1 } : {}, { own: ownNumber(t), none: t.none });
    if (t.text !== undefined) throw new Error(`${JSON.stringify(t.text)} alone is no number: size('…') or files('…') of it`);
    if (t.word !== undefined) {
      const x = scope.get(t.word) ?? known.get(t.word);
      if (!x) throw new Error(`there is no earlier result called ${JSON.stringify(t.word)}`);
      return x;
    }
    if (t.do) {
      const [a, b] = [await run(t.a, scope), await run(t.b, scope)];
      return t.do === "+" ? add(a, b) : t.do === "-" ? add(a, b, -1) : t.do === "*" ? times(a, b) : over(a, b);
    }
    const unit = Object.hasOwn(BY_PLACE, t.call) ? BY_PLACE[t.call] : null;
    if (unit && !(t.call === "total" && t.args.some((a) => a.text === undefined))) {
      if (!t.args.length) throw new Error(`${t.call} needs a path or a filter in quotes`);
      if (t.args.some((a) => a.text === undefined)) throw new Error(`${t.call} takes paths or filters in quotes`);
      const what = { cleanup: "cleanup", days: "days", age: "days", free: "free", capacity: "capacity", used: "used" }[t.call] ?? unit;
      const all = await Promise.all(t.args.map((a) => one(a.text, what)));
      if (["days", "free", "capacity", "used"].includes(what) && all.length > 1) throw new Error(`${t.call} takes one path`);
      return all.reduce((a, b) => add(a, b));
    }
    if (!LISTS.includes(t.call)) throw new Error(`there is no ${t.call}(…): size, files, cleanup, days, free, capacity, sum, avg, min, max, count, share, growth`);
    // (texts in a list are the sizes of what they point to)
    const all = await Promise.all(t.args.map((a) => (a.text !== undefined ? one(a.text, "b") : run(a, scope))));
    if (!all.length) throw new Error(`${t.call} needs something to work on`);
    const [a, b] = all;
    if (["share", "percent", "growth", "diff", "difference"].includes(t.call)) {
      if (all.length !== 2) throw new Error(`${t.call} takes two: ${t.call === "growth" ? "new, old" : t.call.startsWith("diff") ? "one, the other" : "part, whole"}`);
      if (!alike(a.unit, b.unit)) throw new Error(`${t.call}: ${kindOf(a.unit)} and ${kindOf(b.unit)} are different things`);
      if (t.call.startsWith("diff")) return add(a, b, -1);
      if (!b.value) throw new Error(`${t.call}: the ${t.call === "growth" ? "old one" : "whole"} is 0`);
      if (t.call === "growth") return num((a.value - b.value) / b.value, {}, { ...both(a, b), share: true });
      // (a part that isn't in the whole is none)
      const out = a.parts && b.parts ? a.parts.filter((x) => !b.parts.some((y) => samePath(x.path, y.path) || within(x.path, y.path))) : [];
      if (out.length) notes.push(`${out[0].path} is not inside ${b.parts.map((x) => x.path).slice(0, 2).join(", ")}: this compares two things, it is no part`);
      return num(a.value / b.value, {}, { ...both(a, b), share: true });
    }
    if (t.call === "count") return num(all.length, {}, { data: all.some((x) => x.data), places: all.flatMap((x) => x.places) });
    if (all.some((x) => !alike(x.unit, a.unit))) throw new Error(`${t.call}: ${kindOf(a.unit)} and ${kindOf(all.find((x) => !alike(x.unit, a.unit)).unit)} can't go together`);
    if (["sum", "total"].includes(t.call)) return all.reduce((x, y) => add(x, y));
    const rest = all.reduce((x, y) => ({ ...both(x, y) }), all[0]);
    const values = all.map((x) => x.value);
    const value = t.call === "min" ? Math.min(...values) : t.call === "max" ? Math.max(...values) : values.reduce((n, v) => n + v, 0) / values.length;
    return num(value, a.unit, { own: rest.own, data: rest.data, places: rest.places, share: all.every((x) => x.share) });
  };

  const out = [];
  const scope = new Map();
  for (const [i, f] of formulas.entries()) {
    signal?.throwIfAborted();
    const name = String(f?.name ?? "").trim() || `result ${i + 1}`;
    notes.length = 0;
    try {
      const x = await run(parse(f?.formula), scope);
      if (!Number.isFinite(x.value)) throw new Error("this has no result");
      const again = x.parts && twice(x.parts);
      if (again) notes.push(`counted twice: ${again.inside.slice(0, 3).join("; ")}. Without that it is ${written({ ...x, value: again.value })}`);
      if (x.stray?.length) notes.push(`${x.stray[0].path} is not inside what it is taken from`);
      scope.set(name, x);
      known.set(name, x);
      out.push({ name, formula: f.formula, x, notes: [...notes] });
    } catch (e) {
      if (e?.name === "AbortError" || e?.gone) throw e;
      out.push({ name, formula: f?.formula, error: e.message, notes: [] });
    }
  }
  return out;
}

/** `name = formula`, or both by themselves, or a formula without a name. */
function line(x, i) {
  if (x && typeof x === "object") return { name: x.name, formula: x.formula ?? x.expression ?? Object.entries(x).find(([k]) => k !== "name")?.[1] };
  const [, name, formula] = /^\s*([^='"()]{1,120}?)\s*[=:：]\s*(.+)$/s.exec(String(x)) ?? [];
  return name ? { name: name.replace(/^[`*]+|[`*]+$/g, ""), formula } : { name: `result ${i + 1}`, formula: String(x) };
}

/** One call of the tool: `{ text, calc }`, `calc`: what is kept with the conversation, to check what is
 *  written against (numbers.js). */
export async function calculate(args, { signal, known, now } = {}) {
  const formulas = (args.formulas ?? []).slice(0, LINES).map(line);
  if (!formulas.length) throw new Error("formulas: a list of texts, each name = formula");
  const all = await work(formulas, args.scan_id, { signal, known, now });
  const text = JSON.stringify({
    results: all.map((r) => ({ name: r.name, ...(r.error ? { error: r.error, formula: r.formula } : { is: written(r.x), ...(r.x.own && { estimate: "a number of yours is in it: write that it is an estimate, and what it rests on" }) }), ...(r.notes.length && { note: r.notes.join("; ") }) })),
    ...(all.some((r) => r.error) && { what_now: "Correct these. Where a formula can't say it, give your own number as an estimate, and why." }),
    ...(args.formulas.length > LINES && { left_out: args.formulas.length - LINES }),
  });
  const calc = all.filter((r) => r.x).map(({ name, x }) => ({ name, value: x.value, unit: x.unit, places: x.places.slice(0, 20), ...(x.share && { share: true }), ...(x.data && { data: true }), ...(x.own && { own: true }) }));
  return { ok: all.some((r) => r.x), text, calc };
}

/** The results of earlier calls in a conversation, by name, as [work] takes them. (Of what they are made
 *  is not kept: whether something counts twice can't be told of those.) */
export function earlier(messages) {
  const out = new Map();
  const take = ({ name, value, unit, ...more }) => Number.isFinite(value) && unit && typeof unit === "object" && out.set(String(name), num(value, unit, more));
  for (const m of messages) {
    if (Array.isArray(m.calc)) m.calc.forEach(take);
    // (rows of a chart that were worked out: calc in design.js)
    for (const p of m.chart?.panels ?? []) for (const r of p.rows ?? []) if (r.made !== undefined) take({ name: r.name, value: r.value, unit: p.measure === "files" ? { n: 1 } : { b: 1 }, data: true, own: !!r.est });
  }
  return out;
}

/** A formula in words short enough for a chart: names for paths. */
export function inWords(tree, top = true) {
  const name = (text) => {
    try {
      const { path, query } = pointsTo(text, "");
      return [query, path && nameOf(path)].filter(Boolean).join(" · ");
    } catch {
      return text;
    }
  };
  if (tree.number !== undefined) return tree.none ? "" : tree.bytes ? size(tree.number) : String(tree.number);
  if (tree.text !== undefined) return name(tree.text);
  if (tree.word !== undefined) return tree.word;
  if (tree.do) {
    const x = `${inWords(tree.a, false)} ${{ "+": "+", "-": "−", "*": "×", "/": "÷" }[tree.do]} ${inWords(tree.b, false)}`.trim();
    return top ? x : `(${x})`;
  }
  const args = tree.args.map((a) => inWords(a, true));
  return ["size", "bytes", "sum"].includes(tree.call) ? (args.length > 1 && !top ? `(${args.join(" + ")})` : args.join(" + ")) : `${tree.call}(${args.join(", ")})`;
}

