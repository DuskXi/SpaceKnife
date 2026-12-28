// Sums the model asks for, done by the plugin with the program's numbers (`calc`). A formula refers to data,
// not to numbers somebody copied: `size('D:\a', 'D:\b')`, `files('*.iso in D:\a') / files('D:\a')`. It is
// read by a small parser of its own: there are no loops in it, no names but its functions and earlier
// results, and never more lookups than `ASKS`. Every number has a unit; bytes and counts don't add up. When
// something is counted twice, that is said, with the number without it. A number of the model's own may
// stand in one where the program can't measure: then the result is an estimate, and so is what is worked out
// from that (`own`). It is never mistaken for the program's.

import { asker, listed, once } from "./design.js";
import { count, isEnglish, size, t } from "./i18n.js";
import { lookFor, isLost } from "./lost.js";
import { nameOf, samePath, winding, within } from "./paths.js";
import { cancel, union } from "./union.js";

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
const UNCLEAR = "it can't be told whether something in it is counted twice: say so, or use folders that don't lie in each other";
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
      else out.push({ type: "number", value: Number(number) * (u ? 1024 ** Math.max(0, "bkmgt".indexOf(u[0])) : 1), ...(u && { bytes: true }) });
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
 *  percentage. `data`: something of the scan is in it; `own`: a number of the model's is, or it was multiplied
 *  into something nobody measured; `maybe`: something may be counted twice, which can't be told. `terms`, `minus`:
 *  what it is the sum of and what was taken off (union.js), null when that isn't known. `places`: what it is
 *  about; `notes`, `said`: what there is to say about it, for the model and for the user. A share has its `part`
 *  and what it is a part `of`, when these are known, and `pct` when it was multiplied by a hundred. */
const num = (value, unit = {}, more = {}) => ({ value, unit, terms: null, minus: [], own: false, maybe: false, data: false, places: [], notes: [], said: [], ...more });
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
/** What a share gives with a share or a number: parts of the same whole are added like sizes, so nothing is in it
 *  twice; the whole itself is written 1 or 100. Of anything else it can't be told. */
function addShares(a, b, sign) {
  const all = (x, y) => (x.one && !y.pct) || x.hundred;
  if (a.share && b.share && a.pct !== b.pct) [a, b] = [pct(a), pct(b)];
  const s = a.share ? a : b;
  if (all(a, s) && a.hundred && !s.pct) return addShares({ ...a, value: 1, one: true, hundred: false }, b, sign);
  if (all(b, s) && b.hundred && !s.pct) return addShares(a, { ...b, value: 1, one: true, hundred: false }, sign);
  const value = a.value + sign * b.value;
  const x = num(value, {}, { ...both(a, b, value), share: true, pct: !!s.pct });
  const [p, q] = [a, b].map((y) => (y.share ? y.part : all(y, s) ? s.of : null));
  if (p && q && (!a.share || !b.share || sameThings(a.of, b.of))) return { ...x, part: add(p, q, sign), of: s.of };
  // (a hundred percent less a share is as good as the share)
  if (sign < 0 && all(a, s)) return x;
  return a.share && b.share ? { ...x, maybe: x.maybe || sign > 0 } : { ...x, own: true };
}
const sameThings = (a, b) => a === b || (!!keysOf(a) && keysOf(a) === keysOf(b));

function add(a, b, sign = 1) {
  if (a.none) return { ...b, value: -b.value, terms: b.terms && [...b.minus], minus: b.terms ?? [], ...(b.part && { part: null }) };
  if ((a.share || b.share) && alike(a.unit, b.unit) && [a, b].every((x) => x.share || !x.data)) return addShares(a, b, sign);
  if (!alike(a.unit, b.unit)) throw new Error(`${kindOf(a.unit)} and ${kindOf(b.unit)} can't be ${sign > 0 ? "added" : "taken from each other"}`);
  const value = a.value + sign * b.value;
  const x = num(value, a.unit, both(a, b, value));
  if (!countable(x)) return x;
  // (what one of them is made of isn't known: whether the other is in it can't be told)
  if (!a.terms || !b.terms) return { ...x, maybe: true };
  const [plus, minus] = sign > 0 ? [b.terms, b.minus] : [b.minus, b.terms];
  return { ...x, terms: [...a.terms, ...plus], minus: [...a.minus, ...minus] };
}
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
const keysOf = (x) => (x?.terms && !x.minus.length && !x.terms.some((y) => typeof y.id === "symbol") ? x.terms.map((y) => y.id ?? `${y.scan} ${(y.path ?? `${y.under} ${y.query}`).toLowerCase()}`).sort().join("|") : null);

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
  const others = new Set([scan_id, ...formulas.flatMap((f) => [...String(f?.formula ?? "").matchAll(/['"]\s*([\w-]+)::/g)].map((m) => m[1]))]);
  const askIn = (scan) => (name, a) => ask(name, { ...(scan !== scan_id && { scan_id: scan }), ...a });
  const said = new Map();
  const look = async (place, what) => {
    const { scan_id: scan, path, query } = place;
    const there = async (p) => {
      const about = (x) => askIn(scan)("describe", { path: x, top: 1 });
      try {
        return await about(p);
      } catch (e) {
        if (!isLost(e)) throw e;
        // (what is in only one of two scans that are compared isn't lost: it came, or went)
        for (const x of others) if (x !== scan && (await askIn(x)("describe", { path: p, top: 1 }).then(() => true, (y) => (y?.name === "AbortError" ? Promise.reject(y) : false)))) return { path: p, absent: true, size_on_disk: 0, files: 0 };
        const f = await lookFor(p, askIn(scan));
        if (!f.path) throw new Error(f.words);
        return about(f.path);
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
      return num(own.reduce((n, x) => n + x.value, 0), { b: 1 }, { data: true, terms: own, maybe: part, places: [at ?? c.under].filter(Boolean), notes: part ? [`cleanup: only the ${found.length} largest of ${c.count}, so it is more`] : [], said: part ? [t("只算了最大的 {n} 项，实际更多", { n: count(found.length) })] : [] });
    }
    const files = what === "n";
    const unit = files ? { n: 1 } : { b: 1 };
    if (query) {
      const f = await askIn(scan)("find", { ...(at && { path: at }), query, limit: 500 });
      const value = (files ? f.matching_files : f.matching_size_on_disk) ?? 0;
      const under = f.under ?? at;
      const list = listed(f) ? (f.results ?? []).map((x) => ({ path: x.path, value: files ? (x.files ?? 1) : (x.size_on_disk ?? 0) })) : null;
      return num(value, unit, { data: true, terms: [{ query, under, value, scan, files: list }], places: [under].filter(Boolean), notes: f.matching_files ? [] : [`nothing fits ${JSON.stringify(query)}: masks are for names of files, a folder of that name is '\\name'`] });
    }
    if (about.absent) return num(0, unit, { data: true, terms: [], places: [at], notes: [`${at} is only in the other scan: it counts as 0 in ${scan}`] });
    const value = files ? (about.files ?? 1) : (about.size_on_disk ?? 0);
    return num(value, unit, { data: true, terms: [{ path: at, value, scan }], places: [at] });
  };
  const drive = async (text, what) => {
    const { drives = [] } = await ask("list_drives", {});
    const path = pointsTo(text, scan_id).path;
    const d = path && drives.filter((x) => x.total > 0 && (samePath(path, x.path) || within(path, x.path))).sort((a, b) => b.path.length - a.path.length)[0];
    if (!d) throw new Error(`there is no drive ${JSON.stringify(text)}`);
    const value = { free: d.free, used: d.total - d.free }[what] ?? d.total;
    // (what is used is there like a folder, what is free is in none; a drive is both of them)
    const [used, free] = [{ path: d.path, value: d.total - d.free, scan: scan_id }, { id: `free ${d.path}`, value: d.free }];
    return num(value, { b: 1 }, { data: true, terms: what === "free" ? [free] : what === "used" ? [used] : [used, free], places: [d.path] });
  };
  const one = (text, what) => {
    const key = JSON.stringify([text, what]);
    if (!said.has(key)) said.set(key, ["free", "capacity", "used"].includes(what) ? drive(text, what) : look(pointsTo(text, scan_id), what));
    return said.get(key);
  };

  /** A sum with everything in it counted once. */
  const settle = async (x) => {
    if (x.share && x.part?.terms && x.part.terms.length + x.part.minus.length > 1 && !x.part.settled) {
      const part = { ...(await settle({ ...x.part, notes: [], said: [], ofShare: true })), settled: true };
      return { ...x, value: (part.value / x.of.value) * (x.pct ? 100 : 1), part, maybe: x.maybe || part.maybe, notes: mix(x.notes, part.notes), said: mix(x.said, part.said) };
    }
    if (x.share && x.part?.maybe) return { ...x, maybe: true };
    if (!countable(x) || !x.terms || x.terms.length + x.minus.length < 2) return x;
    const [plus, minus] = cancel(x.terms, x.minus);
    const files = x.unit.n === 1;
    const [a, b] = [await union(plus, askIn, files), await union(minus, askIn, files)];
    const again = [...a.again, ...b.again];
    const inside = again.find((y) => y.inside);
    // (a filter without a folder looks through the whole scan)
    const at = (y) => y.path ?? y.under;
    // (with an earlier scan in it, it is about what grew, and nothing is a part of anything)
    const single = new Set([...a.terms, ...b.terms].map((y) => y.scan).filter((x) => x !== undefined)).size === 1;
    const stray = single && b.terms.find((y) => at(y) !== undefined && !a.terms.some((z) => at(z) !== undefined && (y.query !== undefined || z.query === undefined) && z.scan === y.scan && (samePath(at(y), at(z)) || within(at(y), at(z)))));
    const unclear = a.unclear || b.unclear;
    return {
      ...x,
      value: a.value - b.value,
      terms: a.terms,
      minus: b.terms,
      maybe: x.maybe || unclear,
      notes: mix(x.notes, [again.length && `counted once: ${inside ? `${inside.inside} is inside ${inside.of}` : again[0].both.length > 1 ? `${again[0].both.join(" and ")} have the same in them` : `${again[0].both[0]} is in it more than once`}${again.length > 1 ? ", and more like it" : ""}`, stray && !x.ofShare && `${stray.path ?? `${JSON.stringify(stray.query)} in ${stray.under}`} is not inside what it is taken from`].filter(Boolean)),
      said: mix(x.said, [again.length && (inside ? t("{a} 在 {b} 里面，只算了一次", { a: short_(inside.inside), b: short_(inside.of) }) : t("重复的只算了一次"))].filter(Boolean)),
    };
  };

  const run = async (node, scope) => {
    if (node.number !== undefined) return num(node.number, node.bytes ? { b: 1 } : {}, { own: !node.none && (!!node.bytes || !NOTHING_SAID.includes(node.number)), none: node.none, one: node.number === 1 && !node.bytes, hundred: node.number === 100 && !node.bytes, ...(node.bytes && { terms: [{ id: Symbol("own"), value: node.number }] }) });
    // (a place by itself in a sum can only mean how large it is)
    if (node.text !== undefined) return one(node.text, "b");
    if (node.word !== undefined) {
      const x = scope.get(node.word) ?? known.get(node.word);
      if (!x) throw new Error(`there is no earlier result called ${JSON.stringify(node.word)}`);
      return x;
    }
    if (node.do) {
      const [a, b] = [await run(node.a, scope), await run(node.b, scope)];
      if (node.do === "+" || node.do === "-") return add(a, b, node.do === "+" ? 1 : -1);
      const [x, y] = [await settle(a), await settle(b)];
      return node.do === "*" ? times(x, y) : over(x, y);
    }
    const unit = Object.hasOwn(BY_PLACE, node.call) ? BY_PLACE[node.call] : null;
    if (unit && !(node.call === "total" && node.args.some((a) => a.text === undefined))) {
      if (!node.args.length) throw new Error(`${node.call} needs a path or a filter in quotes`);
      if (node.args.some((a) => a.text === undefined)) throw new Error(`${node.call} takes paths or filters in quotes`);
      const what = { cleanup: "cleanup", days: "days", age: "days", free: "free", capacity: "capacity", used: "used" }[node.call] ?? unit;
      const all = await Promise.all(node.args.map((a) => one(a.text, what)));
      if (["days", "free", "capacity", "used"].includes(what) && all.length > 1) throw new Error(`${node.call} takes one path`);
      return all.reduce((a, b) => add(a, b));
    }
    if (!LISTS.includes(node.call)) throw new Error(`there is no ${node.call}(…): size, files, cleanup, days, free, capacity, sum, avg, min, max, count, share, growth`);
    // (texts in a list are the sizes of what they point to)
    const all = await Promise.all(node.args.map(async (a) => (a.text !== undefined ? one(a.text, "b") : settle(await run(a, scope)))));
    if (!all.length) throw new Error(`${node.call} needs something to work on`);
    const [a, b] = all;
    if (["share", "percent", "growth", "diff", "difference"].includes(node.call)) {
      if (all.length !== 2) throw new Error(`${node.call} takes two: ${node.call === "growth" ? "new, old" : node.call.startsWith("diff") ? "one, the other" : "part, whole"}`);
      if (!alike(a.unit, b.unit)) throw new Error(`${node.call}: ${kindOf(a.unit)} and ${kindOf(b.unit)} are different things`);
      if (node.call.startsWith("diff")) return add(a, b, -1);
      if (!b.value) throw new Error(`${node.call}: the ${node.call === "growth" ? "old one" : "whole"} is 0`);
      const value = node.call === "growth" ? (a.value - b.value) / b.value : a.value / b.value;
      const sizes = countable(a) && countable(b);
      const x = num(value, {}, { ...both(a, b, value), share: true, ...(sizes && { part: node.call === "growth" ? add(a, b, -1) : a, of: b }) });
      // (a part that isn't in the whole is none)
      const inB = (y) => b.terms.some((z) => z.scan === y.scan && (samePath(y.path, z.path) || within(y.path, z.path)));
      const out = node.call !== "growth" && a.terms && b.terms ? a.terms.find((y) => y.path !== undefined && b.terms.every((z) => z.path !== undefined) && !inB(y)) : null;
      return out ? { ...x, notes: mix(x.notes, [`${out.path} is not inside ${b.terms.map((z) => z.path).slice(0, 2).join(", ")}: this compares two things, it is no part`]) } : x;
    }
    if (node.call === "count") {
      // (how many different things of the scan; numbers are none)
      if (all.some((x) => !x.data || !x.terms)) throw new Error("count takes paths or filters: how many different ones there are");
      const keys = [...new Set(all.map(keysOf))];
      const value = keys.length;
      return num(value, {}, { data: true, places: all.reduce((l, x) => mix(l, x.places, 100), []), counted: [...new Set(all.flatMap((x) => (keysOf(x) ?? "").split("|")))].sort().join("|") });
    }
    if (all.some((x) => !alike(x.unit, a.unit))) throw new Error(`${node.call}: ${kindOf(a.unit)} and ${kindOf(all.find((x) => !alike(x.unit, a.unit)).unit)} can't go together`);
    if (["sum", "total"].includes(node.call)) return all.reduce((x, y) => add(x, y));
    if (all.every((x) => x.share) && all.some((x) => x.pct)) all.splice(0, all.length, ...all.map(pct));
    const values = all.map((x) => x.value);
    const value = node.call === "min" ? Math.min(...values) : node.call === "max" ? Math.max(...values) : values.reduce((n, v) => n + v, 0) / values.length;
    const rest = all.reduce((x, y) => both(x, y, value), all[0]);
    return num(value, a.unit, { own: rest.own, maybe: rest.maybe, data: rest.data, places: rest.places, notes: rest.notes, said: rest.said, share: all.every((x) => x.share), pct: all.every((x) => x.pct) });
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
      const tree = parse(f?.formula);
      const done = await settle(await run(tree, scope));
      if (!Number.isFinite(done.value)) throw new Error("this has no result");
      const earlier = (word) => scope.get(word) ?? known.get(word);
      const x = { ...done, how: inWords(tree, true, earlier, when).slice(0, HOW), refs: refsIn(tree, earlier) };
      // (whatever made it unclear: it never goes out as if it were measured)
      if (x.own) x.maybe = false; // (an estimate anyway, and called one)
      if (x.maybe) {
        x.notes = mix([UNCLEAR], x.notes);
        x.said = mix(x.said, [t("可能有重复算的，说不清")]);
      }
      scope.set(name, x);
      known.set(name, x);
      // (a share goes out as one, however it was written)
      out.push({ name, formula: f.formula, x: unpct(x), ...(x.pct && { pct: true }), notes: x.notes });
    } catch (e) {
      if (e?.name === "AbortError" || e?.gone) throw e;
      out.push({ name, formula: f?.formula, error: e.message, notes: [] });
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
  const terms = (l) => l.map(({ path, query, under, id, value, scan }) => (path !== undefined ? { path, value, scan } : query !== undefined ? { query, under, value, scan } : { id: typeof id === "string" ? id : "", value }));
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
    out.set(String(name), num(more.pct ? value * 100 : value, unit, { ...more, terms: terms(more.terms), minus: terms(more.minus) ?? [] }));
  };
  for (const m of messages) {
    if (Array.isArray(m.calc)) m.calc.forEach(take);
    // (rows of a chart that were worked out: calc in design.js)
    for (const p of m.chart?.panels ?? []) for (const r of p.rows ?? []) if (r.made !== undefined) take({ name: r.name, value: r.value, unit: p.measure === "files" ? { n: 1 } : { b: 1 }, data: true, own: !!r.est, maybe: !!r.maybe, how: r.made, terms: null });
  }
  return out;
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
  return ["size", "bytes", "sum", "total"].includes(tree.call) ? (args.length > 1 && !top ? `(${args.join(" + ")})` : args.join(" + ")) : `${tree.call}(${args.join(", ")})`;
}
