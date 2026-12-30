// Sums the model asks for, done by the plugin with the program's numbers (`calc`). A formula refers to data,
// not to numbers somebody copied: `size('D:\a', 'D:\b')`, `files('*.iso in D:\a') / files('D:\a')`. It is
// read by a small parser of its own: there are no loops in it, no names but its functions and earlier
// results, and never more lookups than `ASKS`. Every number has a unit; bytes and counts don't add up. When
// something is counted twice, that is said, with the number without it. A number of the model's own may
// stand in one where the program can't measure: then the result is an estimate, and so is what is worked out
// from that (`own`). It is never mistaken for the program's.

import { asker, listed, once } from "./design.js";
import { count, isEnglish, size, t, units } from "./i18n.js";
import { lookFor, isLost } from "./lost.js";
import { nameOf, samePath, winding, within } from "./paths.js";
import { amountOf, astray, less as lessOf, nameOf as nameOfArea, negative, outside, same as sameArea, scansIn, together, worthOf } from "./region.js";
import { closed, stateOf, unevenly, unevenSays, unevenTold, unseenError, whyMissing } from "./seen.js";
import { cancel, touches, union } from "./union.js";

export const CALC = "calc";
export const calcTool = {
  name: CALC,
  description:
    // (rules, no sample calls: a made-up path or scan number is copied as it stands)
    "Works out sums exactly, from SpaceKnife's own numbers: use it instead of reckoning yourself. " +
    "size, files (how many) and cleanup (what SpaceKnife can clean) take one or several things in quotes, each a path or a filter as for `find`. A filter looks through the whole scan, unless the word in and a folder follow it inside the quotes. " +
    "Everything is about the scan in `scan_id`. To take something from another open scan, put the `scan_id` that list_scans gives for it, in full, and two colons before the path or filter, inside the quotes. " +
    "days takes a path: how many days ago it was changed. free, used and capacity take the path of a drive. " +
    "With these go + - * / and brackets, sum, avg, min, max, count (how many different things), share (a part, then the whole) and growth (the new amount, then the old). The name of an earlier result stands for it. " +
    "What lies in something else in the same sum is counted once. An amount you write yourself, or one that is multiplied, makes the result an estimate.",
  input_schema: {
    type: "object",
    required: ["scan_id", "formulas"],
    properties: {
      scan_id: { type: "string" },
      formulas: { type: "array", items: { type: "string" }, description: "Each text: a name you choose, an equals sign, the formula" },
    },
  },
};

/** At most: so many formulas in a call, characters and steps in one, lookups for all of them. */
const LINES = 12;
const LENGTH = 600;
const STEPS = 120;
const ASKS = 60;
/** Pages of what can be cleaned up that are read, and characters of a formula that are kept in words. */
const PAGES = 5;
const HOW = 240;
/** Places that are kept of a sum with the conversation. */
const TERMS = 40;
const UNCLEAR = "it can't be told whether everything in it is counted once: it may be too much or too little. Say so, or use folders that don't lie in each other";
/** The end of a path, for a sentence. */
const short_ = (x) => (/[\\/]/.test(x) ? nameOf(x) : x);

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
      else out.push({ type: "number", value: Number(number) * (u ? units.base ** Math.max(0, "bkmgt".indexOf(u[0])) : 1), ...(u && { bytes: true }) });
    } else if (one !== undefined || two !== undefined) out.push({ type: "text", value: one ?? two });
    else if (word !== undefined) out.push({ type: "word", value: word });
    else out.push({ type: SAME[sign] ?? sign });
  }
  return out;
}

/** One, nothing, and a hundred for percent say nothing about the disk by themselves. */
const NOTHING_SAID = [0, 1, 100];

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
  const nil = (x) => x.number === 0 && !x.bytes;
  // (deep only by its brackets, of which there are at most as many as tokens)
  const sum = () => {
    let a = product();
    while (is("+") || is("-")) {
      const sign = all[i++].type;
      const b = product();
      // (a zero is nothing, of whatever: `0 - size(…)` is what went away)
      if (nil(b)) continue;
      a = !nil(a) ? { do: sign, a, b } : sign === "+" ? b : { do: "-", a: { number: 0, none: true }, b };
    }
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
 *  percentage. `data`: something of the scan is in it; `own`: a number of the model's is, or it was multiplied
 *  into something nobody measured; `maybe`: something may be in it twice or missing, which can't be told. `area`:
 *  the places it is made of (region.js), null when a filter is in it that matches more than is listed; `terms`,
 *  `minus`: what it is the sum of and what was taken off, as it was written, null when that isn't known.
 *  Every number has everything in it once as it stands: nothing is left to be done later. `places`: what it is
 *  about; `notes`, `said`: what there is to say about it, for the model and for the user. A share has its `part`
 *  and what it is a part `of`, when these are known, and `pct` when it was multiplied by a hundred. */
const num = (value, unit = {}, more = {}) => ({ value, unit, area: null, terms: null, minus: [], own: false, maybe: false, data: false, places: [], notes: [], said: [], ...more, share: !!more.share, pct: !!more.pct }); // (yes or no: two that aren't shares must be alike in it)
const KIND = { b: "a size", n: "a number of files", d: "a number of days" };
const kindOf = (u) => {
  const l = Object.entries(u).filter(([, v]) => v);
  if (!l.length) return "a plain number";
  return l.length === 1 && l[0][1] === 1 ? KIND[l[0][0]] : l.map(([k, v]) => `${KIND[k].split(" ").at(-1)}${v === 1 ? "" : `^${v}`}`).join("·");
};
const alike = (a, b) => ["b", "n", "d"].every((k) => (a[k] ?? 0) === (b[k] ?? 0));
const mix = (a, b, most = 6) => [...new Set([...a, ...b])].slice(0, most);
/** Of two numbers in one. A number that has nothing of the scan in it is the model's, whatever it is made of. */
const both = (a, b, value) => {
  const data = a.data || b.data;
  return { own: a.own || b.own || (!data && !NOTHING_SAID.includes(value)), maybe: a.maybe || b.maybe, data, places: mix(a.places, b.places, 100), notes: mix(a.notes, b.notes), said: mix(a.said, b.said) };
};
/** Whether it is a size or a number of files, which can be counted twice. */
const countable = (x) => !x.share && ((x.unit.b === 1 && !x.unit.n && !x.unit.d) || (x.unit.n === 1 && !x.unit.b && !x.unit.d));
const plain = (x) => !Object.values(x.unit).some(Boolean);

/** Shares, times a hundred or not. */
const pct = (x) => (x.pct ? x : { ...x, value: x.value * 100, pct: true });
const unpct = (x) => (x.pct ? { ...x, value: x.value / 100, pct: false } : x);
const sameThings = (a, b) => a === b || (!!keysOf(a) && keysOf(a) === keysOf(b));

/** `three times a folder` is no size of anything: what is multiplied is an estimate, unless by one. */
function times(a, b) {
  const unit = {};
  for (const k of ["b", "n", "d"]) unit[k] = (a.unit[k] ?? 0) + (b.unit[k] ?? 0);
  const l = Object.values(unit);
  if (l.some((v) => Math.abs(v) > 1) || l.filter((v) => v > 0).length > 1) throw new Error(`${kindOf(a.unit)} times ${kindOf(b.unit)} means nothing`);
  if (a.one || b.one) return a.one ? b : a;
  // (a share is written in percent anyway)
  if (a.share !== b.share && (a.share ? b : a).hundred && !a.pct && !b.pct) return pct(a.share ? a : b);
  // (so many percent of a size)
  if (l.some(Boolean) || (a.share && b.share)) [a, b] = [unpct(a), unpct(b)];
  const value = a.value * b.value;
  const x = num(value, unit, both(a, b, value));
  const share = !!(a.share || b.share) && !l.some(Boolean);
  return { ...x, own: x.own || share || l.some(Boolean), share, pct: share && !!(a.pct || b.pct) };
}
/** Divided by how many there are, or by its own kind, it is exact; by anything else an estimate. */
function over(a, b) {
  if (!b.value) throw new Error("this divides by zero");
  if (b.one) return a;
  if (a.pct && b.hundred) return unpct(a);
  if (b.share) [a, b] = [unpct(a), unpct(b)];
  const unit = {};
  for (const k of ["b", "n", "d"]) unit[k] = (a.unit[k] ?? 0) - (b.unit[k] ?? 0);
  const value = a.value / b.value;
  const x = num(value, unit, both(a, b, value));
  const mean = b.counted && a.data && b.counted === keysOf(a);
  if (a.share && !b.share && plain(b)) return { ...x, own: true, share: true, pct: a.pct };
  const share = a.data && b.data && !plain(a) && alike(a.unit, b.unit);
  return { ...x, own: x.own || (plain(b) && !plain(a) && !mean), share, ...(share && countable(a) && { part: a, of: b }) };
}
/** The things a sum is made of, as one text. */
const keysOf = (x) => (x?.area ? nameOfArea(x.area) : x?.terms && !x.minus.length && !x.terms.some((y) => typeof y.id === "symbol") ? x.terms.map((y) => y.id ?? `${y.scan} ${(y.path ?? `${y.under} ${y.query}`).toLowerCase()}`).sort().join("|") : null);

const whole = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const short = (n) => (Math.abs(n) >= 100 || Number.isInteger(n) ? whole(n) : String(Number(n.toFixed(Math.abs(n) < 1 ? 3 : 2))));
const percent = (n) => `${Number((n * 100).toFixed(Math.abs(n) < 0.1 ? 2 : 1))}%`;
/** A number as it is to be written. */
export function written(x) {
  const [b, n, d] = ["b", "n", "d"].map((k) => x.unit[k] ?? 0);
  if (x.share) return percent(unpct(x).value);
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
 * @param total how often the program may still be asked for this answer: `{ left }` (design.js, `asker`)
 * @returns `[{ name, formula, x?, error?, notes }]`, `x` as `num` gives it
 */
export async function work(formulas, scan_id, { signal, known = new Map(), now = Date.now() / 1000, total = null } = {}) {
  const ask = asker(scan_id, signal, ASKS, total);
  /** Every scan the formulas name. */
  const others = new Set([scan_id, ...formulas.flatMap((f) => [...(f?.tree ? textsIn(f.tree).join("\n") : String(f?.formula ?? "")).matchAll(f?.tree ? /^\s*([\w-]+)::/gm : /['"]\s*([\w-]+)::/g)].map((m) => m[1]))]);
  /** What a scan didn't see is no 0 (seen.js). */
  const seen = async (scan, item) => {
    const why = closed(item) ?? (others.size > 1 && !(await stateOf(ask, scan)).done ? "unfinished" : null);
    if (why) throw unseenError({ why, path: item.path, older: scan !== scan_id });
    return item;
  };
  const askIn = (scan) => (name, a) => ask(name, { ...(scan !== scan_id && { scan_id: scan }), ...a });
  const said = new Map();
  const look = async (place, what) => {
    const { scan_id: scan, path, query } = place;
    const there = async (p) => {
      const about = (x) => askIn(scan)("describe", { path: x, top: 1 });
      try {
        return await seen(scan, await about(p));
      } catch (e) {
        if (!isLost(e)) throw e;
        // (what is in only one of two scans that are compared isn't lost: it came, or went)
        for (const x of others) {
          if (x === scan || !(await askIn(x)("describe", { path: p, top: 1 }).then(() => true, (y) => (y?.name === "AbortError" ? Promise.reject(y) : false)))) continue;
          const why = await whyMissing(askIn(scan), scan, p);
          if (why) throw unseenError({ why, path: p, older: scan !== scan_id });
          return { path: p, absent: true, size_on_disk: 0, files: 0 };
        }
        const f = await lookFor(p, askIn(scan));
        if (!f.path) throw new Error(f.words);
        return seen(scan, await about(f.path));
      }
    };
    const about = path ? await there(path) : null;
    const at = about?.path;
    if (what === "days") {
      if (query) throw new Error("days takes a path");
      const when = Date.parse(about.modified ?? "");
      if (!Number.isFinite(when)) throw new Error(`it isn't known when ${JSON.stringify(at)} was changed`);
      return num(Math.max(0, (now * 1000 - when) / 86_400_000), { d: 1 }, { data: true, places: [at] });
    }
    if (what === "cleanup") {
      if (query) throw new Error("cleanup takes a path");
      const found = [];
      let c;
      // (a page at a time: the small ones add up too)
      for (let i = 0; i < PAGES && (!c || c.more || found.length < (c.count ?? 0)); i++) {
        c = await askIn(scan)("cleanup_candidates", { ...(at && { path: at }), limit: 200, ...(found.length && { offset: found.length }) });
        if (!c.candidates?.length) break;
        found.push(...c.candidates);
      }
      const own = once(found.filter((x) => !x.from_extension_pack)).map((x) => ({ path: x.path, value: x.size_on_disk ?? 0, scan }));
      const part = c.count > found.length;
      return num(own.reduce((n, x) => n + x.value, 0), { b: 1 }, { data: true, terms: own, area: amountOf(own), maybe: part, places: [at ?? c.under].filter(Boolean), notes: part ? [`cleanup: only the ${found.length} largest of ${c.count}, so it is more`] : [], said: part ? [t("只算了最大的 {n} 项，实际更多", { n: count(found.length) })] : [] });
    }
    const files = what === "n";
    const unit = files ? { n: 1 } : { b: 1 };
    if (query) {
      const f = await askIn(scan)("find", { ...(at && { path: at }), query, limit: 500 });
      const value = (files ? f.matching_files : f.matching_size_on_disk) ?? 0;
      const under = f.under ?? at;
      const list = listed(f) ? (f.results ?? []).map((x) => ({ path: x.path, value: files ? (x.files ?? 1) : (x.size_on_disk ?? 0) })) : null;
      return num(value, unit, { data: true, terms: [{ query, under, value, scan, files: list, count: f.matching_files ?? 0 }], area: list && amountOf(list.map((x) => ({ ...x, scan }))), places: [under].filter(Boolean), notes: f.matching_files ? [] : [`nothing fits ${JSON.stringify(query)}: masks are for names of files, a folder of that name is '\\name'`] });
    }
    if (about.absent) return num(0, unit, { data: true, terms: [], area: amountOf([]), places: [at], notes: [`${at} is only in the other scan: it counts as 0 in ${scan}`], said: [scan === scan_id ? t("{name} 在这次扫描里没有，按 0 算", { name: nameOf(at) }) : t("{name} 在那次扫描里没有，按 0 算", { name: nameOf(at) })] });
    const value = files ? (about.files ?? 1) : (about.size_on_disk ?? 0);
    const it = [{ path: at, value, scan }];
    return num(value, unit, { data: true, terms: it, area: amountOf(it), places: [at] });
  };
  const drive = async (text, what) => {
    const { drives = [] } = await ask("list_drives", {});
    const path = pointsTo(text, scan_id).path;
    const d = path && drives.filter((x) => x.total > 0 && (samePath(path, x.path) || within(path, x.path))).sort((a, b) => b.path.length - a.path.length)[0];
    if (!d) throw new Error(`there is no drive ${JSON.stringify(text)}`);
    const value = { free: d.free, used: d.total - d.free }[what] ?? d.total;
    // (what is used is there like a folder, what is free is in none; a drive is both of them)
    const [used, free] = [{ path: d.path, drive: true, value: d.total - d.free, scan: scan_id }, { id: `free ${d.path}`, value: d.free }];
    const it = what === "free" ? [free] : what === "used" ? [used] : [used, free];
    return num(value, { b: 1 }, { data: true, terms: it, area: amountOf(it), places: [d.path] });
  };
  const one = (text, what) => {
    const key = JSON.stringify([text, what]);
    if (!said.has(key)) said.set(key, ["free", "capacity", "used"].includes(what) ? drive(text, what) : look(pointsTo(text, scan_id), what));
    return said.get(key);
  };

  /** What there is to say about a sum: what was in it twice, and what can't be told. */
  const told = (x, { again = null, more = false, unclear = false, stray = null }) => ({
    ...x,
    maybe: x.maybe || unclear,
    notes: mix(x.notes, [again && `counted once: ${again.inside ? `${again.inside} is inside ${again.of}` : again.both.length > 1 ? `${again.both.join(" and ")} have the same in them` : `${again.both[0]} is in it more than once`}${more ? ", and more like it" : ""}`, stray && `${stray} is not inside what it is taken from`].filter(Boolean)),
    said: mix(x.said, [again && (again.inside ? t("{a} 在 {b} 里面，只算了一次", { a: short_(again.inside), b: short_(again.of) }) : t("重复的只算了一次"))].filter(Boolean)),
  });
  const files = (x) => x.unit.n === 1;
  const unitsOf = (a, b, sign) => {
    if (!alike(a.unit, b.unit)) throw new Error(`${kindOf(a.unit)} and ${kindOf(b.unit)} can't be ${sign > 0 ? "added" : "taken from each other"}`);
  };
  const shares = (a, b) => (a.share || b.share) && alike(a.unit, b.unit) && [a, b].every((x) => x.share || !x.data);

  const easy = (x) => !x.none && !x.share && countable(x) && !!x.terms && !x.minus.length;
  /** Several numbers together, whatever is in more than one of them once. */
  const all_ = async (list) => {
    const [first, ...others] = list;
    if (!others.length) return first;
    if (!list.every((x) => easy(x) && alike(x.unit, first.unit))) {
      let x = first;
      for (const y of others) x = await pair(x, y, 1);
      return x;
    }
    const terms = list.flatMap((x) => x.terms);
    const sum = (value, more) => num(value, first.unit, { ...list.reduce((x, y) => both(x, y, value), first), terms, ...more, minus: [] });
    if (list.every((x) => x.area)) {
      const { amount, again, known: sure } = await together(list.map((x) => x.area), askIn);
      return told(sum(worthOf(amount), { area: amount }), { again, more: again?.more, unclear: !sure });
    }
    const u = await union(terms, askIn, files(first));
    return told(sum(u.value, { area: null }), { again: u.again.find((y) => y.inside) ?? u.again[0], more: u.again.length > 1, unclear: u.unclear });
  };

  /** A number that is all its `terms` together without all its `minus`; null when it came about another way. */
  const unordered = (x) => {
    if (!x.area || !x.minus.length) return x;
    const nodes = (l) => l.flatMap((y) => (y.files ? y.files.map((f) => ({ ...f, scan: y.scan })) : [y]));
    const of = [[x.terms, x.minus], cancel(x.terms, x.minus)].find(([terms, minus]) => sameArea(x.area, lessOf(nodes(terms), nodes(minus))));
    return of ? { ...x, terms: of[0], minus: of[1] } : null;
  };
  /** Two numbers, one after the other: `a + b`, or `a - b` with `sign` -1. */
  const pair = async (a, b, sign, quiet = false) => {
    if (a.none) return { ...b, value: -b.value, terms: b.terms && b.minus, minus: b.terms ?? [], area: b.area && negative(b.area), ...(b.part && { part: null }) };
    if (shares(a, b)) return addShares(a, b, sign);
    unitsOf(a, b, sign);
    const value = a.value + sign * b.value;
    const x = num(value, a.unit, both(a, b, value));
    if (!countable(x)) return x;
    if (sign > 0 && a.terms && b.terms && !a.minus.length && !b.minus.length) return all_([a, b]);
    // (what one of them is made of isn't known: whether the other is in it can't be told)
    if (!a.terms || !b.terms) return { ...x, maybe: true };
    const parts = () => {
      const [plus, minus] = sign > 0 ? [b.terms, b.minus] : [b.minus, b.terms];
      return { plus, minus, made: { terms: [...a.terms, ...plus], minus: [...a.minus, ...minus] } };
    };
    if (a.area && b.area) {
      const { amount, again, known: sure } = await together([a.area, sign > 0 ? b.area : negative(b.area)], askIn);
      // (with an earlier scan in it, it is about what grew, and nothing is a part of anything)
      const stray = !quiet && scansIn(amount) < 2 ? astray(amount)?.path : null;
      return told({ ...x, value: worthOf(amount), area: amount, ...parts().made }, { again, more: again?.more, unclear: !sure, stray });
    }
    // (from here on it goes by what was added and what was taken away, whatever came first: with something put back into
    // a place that was taken away, that isn't the same)
    if (!(a = unordered(a)) || !(b = unordered(b))) return { ...x, maybe: true, terms: null, minus: [], area: null };
    const { plus, minus, made } = parts();
    // Filters that match more than is listed: the program is asked what they come to together.
    if (sign > 0 && !a.terms.length && !b.minus.length) return pair(b, { ...a, value: -a.value, terms: a.minus, minus: [], area: a.area && negative(a.area) }, -1, quiet);
    if (sign < 0 && !b.minus.length) {
      const [p, m] = [await union(a.terms, askIn, files(a)), await union(made.minus, askIn, files(a))];
      const at = (y) => y.path ?? y.under;
      const stray = quiet || new Set([...made.terms, ...made.minus].map((y) => y.scan).filter((y) => y !== undefined)).size > 1 ? null : b.terms.find((y) => at(y) !== undefined && !a.terms.some((z) => at(z) !== undefined && (y.query !== undefined || z.query === undefined) && (samePath(at(y), at(z)) || within(at(y), at(z)))));
      const again = [...p.again, ...m.again];
      return told({ ...x, value: p.value - m.value, ...made }, { again: again.find((y) => y.inside) ?? again[0], more: again.length > 1, unclear: p.unclear || m.unclear, stray: stray && (stray.path ?? `${JSON.stringify(stray.query)} in ${stray.under}`) });
    }
    // (what was taken off and is put back, by the same name)
    const [back, off, put] = cancel(plus, a.minus);
    const [kept, taken, lost] = sign > 0 ? cancel(a.terms, minus) : [a.terms, minus, []];
    // (only what has nothing in common with the rest cancels out)
    if (touches(put, [...back, ...off, ...taken, ...lost]) || touches(lost, [...kept, ...back, ...off, ...taken])) return { ...x, maybe: true, terms: null, minus: [] };
    if (!off.length && !taken.length && !lost.length) {
      const u = await union([...kept, ...back], askIn, files(a));
      return told({ ...x, value: u.value, terms: [...kept, ...back], minus: [] }, { again: u.again.find((y) => y.inside) ?? u.again[0], more: u.again.length > 1, unclear: u.unclear });
    }
    const unclear = touches([...kept, ...off], [...back, ...taken]);
    return told({ ...x, ...(unclear ? { terms: null, minus: [] } : { terms: [...kept, ...lost, ...back], minus: [...off, ...taken, ...lost] }) }, { unclear });
  };

  /** What a share gives with a share or a number: parts of the same whole are added like sizes, so nothing is in it
   *  twice; the whole itself is written 1 or 100. Of anything else it can't be told. */
  const addShares = async (a, b, sign) => {
    const whole = (x, y) => (x.one && !y.pct) || x.hundred;
    if (a.share && b.share && a.pct !== b.pct) [a, b] = [pct(a), pct(b)];
    const s = a.share ? a : b;
    if (whole(a, s) && a.hundred && !s.pct) return addShares({ ...a, value: 1, one: true, hundred: false }, b, sign);
    if (whole(b, s) && b.hundred && !s.pct) return addShares(a, { ...b, value: 1, one: true, hundred: false }, sign);
    const value = a.value + sign * b.value;
    const x = num(value, {}, { ...both(a, b, value), share: true, pct: !!s.pct });
    const [p, q] = [a, b].map((y) => (y.share ? y.part : whole(y, s) ? s.of : null));
    if (p && q && (!a.share || !b.share || sameThings(a.of, b.of))) {
      const part = await pair({ ...p, notes: [], said: [] }, { ...q, notes: [], said: [] }, sign, true);
      return { ...x, value: (part.value / s.of.value) * (s.pct ? 100 : 1), part, of: s.of, maybe: x.maybe || part.maybe, notes: mix(x.notes, part.notes), said: mix(x.said, part.said) };
    }
    // (a hundred percent less a share is as good as the share)
    if (sign < 0 && whole(a, s)) return x;
    return a.share && b.share ? { ...x, maybe: x.maybe || sign > 0 } : { ...x, own: true };
  };
  /** The operands of a row of pluses: they are put together at once. */
  const plusses = (node) => (node.do === "+" ? [...plusses(node.a), ...plusses(node.b)] : [node]);

  const run = async (node, scope) => {
    if (node.number !== undefined) return num(node.number, node.bytes ? { b: 1 } : {}, { own: !node.none && (!!node.bytes || !NOTHING_SAID.includes(node.number)), none: node.none, one: node.number === 1 && !node.bytes, hundred: node.number === 100 && !node.bytes, ...(node.bytes && ownBytes(node.number)) });
    // (a place by itself in a sum can only mean how large it is)
    if (node.text !== undefined) return one(node.text, "b");
    if (node.word !== undefined) {
      const x = scope.get(node.word) ?? known.get(node.word);
      if (!x) throw new Error(`there is no earlier result called ${JSON.stringify(node.word)}`);
      return x;
    }
    // (places that were asked for already: `steps`)
    if (node.here) return num(node.here.reduce((n, x) => n + x.value, 0), { [node.unit]: 1 }, { data: true, terms: node.here, area: amountOf(node.here), places: node.here.map((x) => x.path) });
    if (node.do) {
      if (node.do === "+") {
        const is = new Map();
        for (const x of plusses(node)) is.set(x, await run(x, scope));
        const list = [...is.values()];
        if (list.every(easy)) return all_(list);
        // (with something taken off in between, the order counts)
        const fold = async (x) => is.get(x) ?? pair(await fold(x.a), await fold(x.b), 1);
        return fold(node);
      }
      const [a, b] = [await run(node.a, scope), await run(node.b, scope)];
      return node.do === "-" ? pair(a, b, -1) : node.do === "*" ? times(a, b) : over(a, b);
    }
    const unit = Object.hasOwn(BY_PLACE, node.call) ? BY_PLACE[node.call] : null;
    if (unit && !(node.call === "total" && node.args.some((a) => a.text === undefined))) {
      if (!node.args.length) throw new Error(`${node.call} needs a path or a filter in quotes`);
      if (node.args.some((a) => a.text === undefined)) throw new Error(`${node.call} takes paths or filters in quotes`);
      const what = { cleanup: "cleanup", days: "days", age: "days", free: "free", capacity: "capacity", used: "used" }[node.call] ?? unit;
      const all = await Promise.all(node.args.map((a) => one(a.text, what)));
      if (["days", "free", "capacity", "used"].includes(what) && all.length > 1) throw new Error(`${node.call} takes one path`);
      return all_(all);
    }
    if (!LISTS.includes(node.call)) throw new Error(`there is no ${node.call}(…): size, files, cleanup, days, free, capacity, sum, avg, min, max, count, share, growth`);
    // (texts in a list are the sizes of what they point to)
    const all = await Promise.all(node.args.map(async (a) => (a.text !== undefined ? one(a.text, "b") : run(a, scope))));
    if (!all.length) throw new Error(`${node.call} needs something to work on`);
    const [a, b] = all;
    if (["share", "percent", "growth", "diff", "difference"].includes(node.call)) {
      if (all.length !== 2) throw new Error(`${node.call} takes two: ${node.call === "growth" ? "new, old" : node.call.startsWith("diff") ? "one, the other" : "part, whole"}`);
      if (!alike(a.unit, b.unit)) throw new Error(`${node.call}: ${kindOf(a.unit)} and ${kindOf(b.unit)} are different things`);
      if (node.call.startsWith("diff")) return pair(a, b, -1);
      if (!b.value) throw new Error(`${node.call}: the ${node.call === "growth" ? "old one" : "whole"} is 0`);
      const value = node.call === "growth" ? (a.value - b.value) / b.value : a.value / b.value;
      const sizes = countable(a) && countable(b);
      const x = num(value, {}, { ...both(a, b, value), share: true, ...(sizes && { part: node.call === "growth" ? await pair({ ...a, notes: [], said: [] }, { ...b, notes: [], said: [] }, -1, true) : a, of: b }) });
      // (a part that isn't in the whole is none)
      const [one_, two] = [a, b].map((y) => (y.terms?.length === 1 && !y.minus.length ? y.terms[0].path : null));
      if (node.call === "growth") return one_ && two && !samePath(one_, two) ? { ...x, notes: mix(x.notes, [`${one_} and ${two} are two different places: this says how much larger one is, not that anything grew`]), said: mix(x.said, [t("比的是两个不同的地方，不是长了多少")]) } : x;
      const out = a.area && b.area ? outside(a.area, b.area) : null;
      return out ? { ...x, notes: mix(x.notes, [`${out} is not inside ${b.places.slice(0, 2).join(", ")}: this compares two things, it is no part`]) } : x;
    }
    if (node.call === "count") {
      // (how many different things of the scan; numbers are none)
      if (all.some((x) => !x.data || !x.terms)) throw new Error("count takes paths or filters: how many different ones there are");
      const keys = [...new Set(all.map(keysOf))];
      const value = keys.length;
      return num(value, {}, { data: true, places: all.reduce((l, x) => mix(l, x.places, 100), []), counted: [...new Set(all.flatMap((x) => (keysOf(x) ?? "").split("|")))].sort().join("|") });
    }
    if (all.some((x) => !alike(x.unit, a.unit))) throw new Error(`${node.call}: ${kindOf(a.unit)} and ${kindOf(all.find((x) => !alike(x.unit, a.unit)).unit)} can't go together`);
    if (["sum", "total"].includes(node.call)) return all_(all);
    if (all.every((x) => x.share) && all.some((x) => x.pct)) all.splice(0, all.length, ...all.map(pct));
    const values = all.map((x) => x.value);
    const value = node.call === "min" ? Math.min(...values) : node.call === "max" ? Math.max(...values) : values.reduce((n, v) => n + v, 0) / values.length;
    const rest = all.reduce((x, y) => both(x, y, value), all[0]);
    return num(value, a.unit, { own: rest.own, maybe: rest.maybe, data: rest.data, places: rest.places, notes: rest.notes, said: rest.said, share: all.every((x) => x.share), pct: all.every((x) => x.pct) });
  };

  /** Which scans a formula is about, also by way of earlier results. */
  const scansOf = (node, earlier) => {
    const all = new Set();
    const walk = (n) => {
      if (n.text !== undefined) all.add(pointsTo(n.text, scan_id).scan_id);
      else if (n.word !== undefined) for (const y of earlier(n.word)?.scans ?? []) all.add(y);
      else if (n.here) for (const y of n.here) all.add(y.scan);
      else for (const y of [n.a, n.b, ...(n.args ?? [])]) if (y) walk(y);
    };
    walk(node);
    return [...all];
  };
  const out = [];
  const scope = new Map();
  // (with two scans in it, a formula says of which day each is)
  const several = others.size > 1;
  const days = several ? await daysOf(ask, signal) : null;
  const when = several ? (scan) => (!scan || scan === scan_id ? t("现在") : (days.get(scan) ?? t("以前"))) : null;
  for (const [i, f] of formulas.entries()) {
    signal?.throwIfAborted();
    const name = String(f?.name ?? "").trim() || `result ${i + 1}`;
    try {
      const tree = f?.tree ?? parse(f?.formula);
      const done = await run(tree, scope);
      if (!Number.isFinite(done.value)) throw new Error("this has no result");
      const earlier = (word) => scope.get(word) ?? known.get(word);
      const x = { ...done, ...(!f?.tree && { how: inWords(tree, true, earlier, when).slice(0, HOW), refs: refsIn(tree, earlier) }) };
      // (whatever made it unclear: it never goes out as if it were measured)
      if (x.own) x.maybe = false; // (an estimate anyway, and called one)
      // (what one of two scans couldn't read looks like a change)
      x.scans = scansOf(tree, earlier);
      const older = x.scans.length === 2 && x.scans.find((y) => y !== scan_id);
      if (older && x.scans.includes(scan_id)) {
        const sides = [{ ask, scan_id }, { ask: askIn(older), scan_id: older }];
        const places = [...new Set(x.places ?? [])].slice(0, 3);
        const found = (await Promise.all((places.length ? places : [null]).map((path) => unevenly(sides, path)))).filter(Boolean);
        const uneven = found.find((y) => !y.where) ?? (found.length ? { where: found.flatMap((y) => y.where) } : null);
        if (uneven) {
          x.notes = mix(x.notes, [unevenTold(uneven)]);
          x.said = mix(x.said, [unevenSays(uneven)]);
        }
      }
      if (x.maybe) {
        x.notes = mix([UNCLEAR], x.notes);
        x.said = mix(x.said, [t("可能多算或少算，说不清")]);
      }
      scope.set(name, x);
      known.set(name, x);
      // (a share goes out as one, however it was written)
      out.push({ name, formula: f.formula, x: unpct(x), ...(x.pct && { pct: true }), notes: x.notes });
    } catch (e) {
      if (e?.name === "AbortError" || e?.gone) throw e;
      out.push({ name, formula: f?.formula, error: e.message, ...(e.unseen && { unseen: e.unseen }), notes: [] });
    }
  }
  return out;
}

/** `name = formula`, or both by themselves, or a formula without a name. Its length is looked at first: a model
 *  that doesn't stop may write a page of blanks. */
function line(x, i) {
  if (x && typeof x === "object") return { name: String(x.name ?? "").trim().slice(0, 120), formula: x.formula ?? x.expression ?? Object.entries(x).find(([k]) => k !== "name")?.[1] };
  const text = String(x).trim();
  const name = `result ${i + 1}`;
  if (text.length > LENGTH + 130) return { name, formula: text.slice(0, LENGTH + 1) };
  const at = text.search(/[=＝:：'"()]/);
  if (at < 1 || at > 120 || /['"()]/.test(text[at])) return { name, formula: text };
  return { name: text.slice(0, at).trim().replace(/^[`*]+|[`*]+$/g, "") || name, formula: text.slice(at + 1).trim() };
}

/** One call of the tool: `{ text, calc }`, `calc`: what is kept with the conversation, to check what is
 *  written against (numbers.js). */
export async function calculate(args, { signal, known, now, total } = {}) {
  const formulas = (args.formulas ?? []).slice(0, LINES).map(line);
  if (!formulas.length) throw new Error("formulas: a list of texts, each name = formula");
  const all = await work(formulas, args.scan_id, { signal, known, now, total });
  const text = JSON.stringify({
    results: all.map((r) => ({ name: r.name, ...(r.error ? { error: r.error, formula: r.formula } : { is: written(r.x), ...(r.x.own && { estimate: "nobody measured this: write that it is an estimate, and what it rests on" }) }), ...(r.notes.length && { note: r.notes.join("; ") }) })),
    ...(all.some((r) => r.error) && { what_now: "Correct these. Where a formula can't say it, give your own number as an estimate, and why." }),
    ...(args.formulas.length > LINES && { left_out: args.formulas.length - LINES }),
  });
  const flags = (x) => ({ ...(x.share && { share: true }), ...(x.data && { data: true }), ...(x.own && { own: true }), ...(x.maybe && { maybe: true }), ...(x.said.length && { said: x.said }) });
  // (a filter's files aren't kept: it can be asked for again)
  const terms = (l) => l.map(({ path, query, under, id, value, scan, drive }) => (path !== undefined ? { path, value, scan, ...(drive && { drive }) } : query !== undefined ? { query, under, value, scan } : { id: typeof id === "string" ? id : "", value }));
  const calc = all.filter((r) => r.x).map(({ name, x, pct }) => ({ name, value: x.value, unit: x.unit, how: x.how, places: x.places.slice(0, 20), ...flags(x), ...(pct && { pct }), ...(x.terms && x.terms.length + x.minus.length <= TERMS && { terms: terms(x.terms), minus: terms(x.minus) }) }));
  return { ok: all.some((r) => r.x), text, calc };
}

/** The results of earlier calls in a conversation, by name, as [work] takes them. */
export function earlier(messages) {
  const out = new Map();
  // (numbers of the model's own are never the same thing)
  const terms = (l) => (Array.isArray(l) ? l.map((x) => (x.id === "" ? { ...x, id: Symbol("own") } : x)) : null);
  const take = ({ name, value, unit, ...more }) => {
    if (!Number.isFinite(value) || !unit || typeof unit !== "object") return;
    const [plus, minus] = [terms(more.terms), terms(more.minus) ?? []];
    // (what it was made of, unless that comes to something else: then it isn't known any more)
    const places = plus && [...plus, ...minus].every((x) => x.query === undefined);
    const area = places ? lessOf(plus, minus) : null;
    const same = !area || Math.abs(worthOf(area) - value) < 1;
    out.set(String(name), num(more.pct ? value * 100 : value, unit, { ...more, area: same ? area : null, terms: same ? plus : null, minus: same ? minus : [] }));
  };
  for (const m of messages) {
    if (Array.isArray(m.calc)) m.calc.forEach(take);
    // (rows of a chart that were worked out: calc in design.js)
    for (const p of (m.chart ?? m.looked)?.panels ?? []) for (const r of p.rows ?? []) if (r.made !== undefined) take({ name: r.name, value: r.value, unit: p.measure === "files" ? { n: 1 } : { b: 1 }, data: true, own: !!r.est, maybe: !!r.maybe, how: r.made, terms: null });
  }
  return out;
}

/** All that stands in quotes in a formula. */
const textsIn = (node) => (node.text !== undefined ? [node.text] : [node.a, node.b, ...(node.args ?? [])].filter(Boolean).flatMap(textsIn));

/**
 * An amount and what happens to it, one step after the other: each takes or gives only what the steps before it didn't.
 * @param list `{ tree, less }`, the first where it starts: `tree` as `parse` gives it, or `{ here: [{ path, value, scan }],
 *   unit }`, places whose size is known; `less`: it is taken away
 * @returns the amount after each, as `num` gives it. Fails with the reason when one can't be worked out
 */
export async function steps(list, scan_id, o = {}) {
  const at = (i) => `\u0000${i}`;
  const all = await work(list.map(({ tree, less }, i) => ({ name: at(i), tree: i ? { do: less ? "-" : "+", a: { word: at(i - 1) }, b: tree } : tree })), scan_id, { ...o, known: new Map(o.known) });
  const bad = all.findIndex((r) => r.error);
  if (bad >= 0) throw Object.assign(new Error(all[bad].error), { step: bad, unseen: all[bad].unseen });
  return all.map((r) => r.x);
}
/** The places a number was worked out from, the largest first: `[{ path, value }]`, of the scan `scan_id`; null where it
 *  is only known which, not how large. `more`: how many files aren't listed; `two`: there is another scan in it. */
export function madeFrom(x, scan_id) {
  const all = [...(x.terms ?? []), ...x.minus].flatMap((y) => (y.files ? y.files.map((f) => ({ ...f, scan: y.scan })) : y.path !== undefined && !y.drive ? [y] : []));
  const mine = new Map(all.filter((y) => y.scan === scan_id).map((y) => [y.path, { path: y.path, value: y.value }]));
  const more = [...(x.terms ?? []), ...x.minus].reduce((n, y) => n + (y.query !== undefined && !y.files && y.scan === scan_id ? (y.count ?? 1) : 0), 0);
  return { more, places: x.terms ? [...mine.values()].sort((a, b) => b.value - a.value) : null, two: new Set([...(x.terms ?? []), ...x.minus].map((y) => y.scan).filter((y) => y !== undefined)).size > 1 };
}

/** How many numbers of the scan, or of the model's, a formula is made of. */
const refsIn = (node, earlier) =>
  node.word !== undefined ? (earlier(node.word)?.refs ?? 1) : node.text !== undefined || (node.number !== undefined && !node.none) ? 1 : node.do ? refsIn(node.a, earlier) + refsIn(node.b, earlier) : (node.args ?? []).reduce((n, x) => n + refsIn(x, earlier), 0);

/** When each open scan was made: its number → a day, with the hour where two are of the same. */
async function daysOf(ask, signal) {
  const { scans = [] } = await ask("list_scans", {}).catch((e) => (signal?.throwIfAborted(), {}));
  const at = scans.map((x) => [x.scan_id, new Date(x.finished_at ?? NaN)]).filter(([, d]) => Number.isFinite(d.getTime()));
  const say = (d, more) => new Intl.DateTimeFormat(isEnglish() ? "en" : "zh-CN", { month: isEnglish() ? "short" : "long", day: "numeric", ...more }).format(d);
  return new Map(at.map(([id, d]) => [id, at.filter(([, x]) => say(x) === say(d)).length > 1 ? say(d, { hour: "2-digit", minute: "2-digit", hour12: false }) : say(d)]));
}

/** A size the model wrote itself is a thing of its own, the same as nothing else. */
const ownBytes = (value) => {
  const it = [{ id: Symbol("own"), value }];
  return { terms: it, area: amountOf(it) };
};

/** What a function gives, as a person would say it. */
const CALLED = {
  free: (a) => t("{a} 的剩余空间", { a }),
  used: (a) => t("{a} 的已用空间", { a }),
  capacity: (a) => t("{a} 的总容量", { a }),
  cleanup: (a, _, all) => t("{all} 里能清理的", { all }),
  files: (a, _, all) => t("{all} 的文件个数", { all }),
  days: (a) => t("{a} 有几天没改", { a }),
  share: (a, b) => t("{a} 占 {b} 的比例", { a, b }),
  growth: (a, b) => t("{a} 比 {b} 多了几成", { a, b }),
  avg: (a, _, all) => t("{all} 的平均", { all }),
  min: (a, _, all) => t("{all} 里最小的", { all }),
  max: (a, _, all) => t("{all} 里最大的", { all }),
  count: (a, _, all) => t("{all} 一共几项", { all }),
};
for (const [other, is] of Object.entries({ age: "days", percent: "share", average: "avg", mean: "avg" })) CALLED[other] = CALLED[is];

/** A formula in words for a chart: names for paths; an earlier result stands there as what it was made of.
 *  `earlier(word)` gives that. */
export function inWords(tree, top = true, earlier = () => null, when = null) {
  const name = (text) => {
    try {
      const { path, query, scan_id } = pointsTo(text, "");
      const what = [query, path && nameOf(path)].filter(Boolean).join(" · ");
      return when ? t("{when}的 {what}", { when: when(scan_id), what }) : what;
    } catch {
      return text;
    }
  };
  const words = (node, first) => inWords(node, first, earlier, when);
  if (tree.number !== undefined) return tree.none ? "" : tree.bytes ? size(tree.number) : String(tree.number);
  if (tree.text !== undefined) return name(tree.text);
  if (tree.word !== undefined) {
    const x = earlier(tree.word);
    // (a number of the model's as the number it is)
    const how = x && !x.data ? written(x) : (x?.how ?? tree.word);
    return how.length > HOW / 2 ? `${how.slice(0, HOW / 2)}…` : top || !/ /.test(how) ? how : `(${how})`;
  }
  if (tree.do) {
    const x = `${words(tree.a, false)} ${{ "+": "+", "-": "−", "*": "×", "/": "÷" }[tree.do]} ${words(tree.b, false)}`.trim();
    return top ? x : `(${x})`;
  }
  const args = tree.args.map((a) => words(a, true));
  return ["size", "bytes", "sum", "total"].includes(tree.call) ? (args.length > 1 && !top ? `(${args.join(" + ")})` : args.join(" + ")) : (CALLED[tree.call]?.(args[0] ?? "", args[1] ?? "", args.join(t("、"))) ?? `${tree.call}(${args.join(", ")})`);
}
