// How much several places and filters come to together, everything counted once (calc.js). What lies inside
// something else is not added again. Where filters match more files than are listed, the program is asked
// once more: for what two of them share, or for both as one. When even that can't tell, it is said, and
// the sum is no measurement.

import { listed, once, whereHomeIs } from "./design.js";
import { flat, samePath, within } from "./paths.js";

/** So many places can be held against a filter one by one. */
const EACH = 8;

/** Which kinds of conditions a filter has: those of a kind in `W` (names, classes), `P` (folders) and `T`
 *  (tags) are alternatives, all others have to hold together (docs/filter-syntax.md, section 5). */
function kindsOf(query) {
  const out = new Set();
  if (query.includes('"')) return new Set(["?"]);
  for (const x of query.split(";").map((y) => y.trim()).filter(Boolean)) {
    if (x.startsWith("|")) out.add("N");
    else if (x.startsWith("\\")) out.add("P");
    else if (/^:class:/i.test(x)) out.add("W");
    else if (/^:(?:tag:|red|yellow|green|blue|all)/i.test(x)) out.add("T");
    else if (x.startsWith(":")) out.add("A");
    else if (/^(?:[mca]\s*)?[<>]/i.test(x)) out.add("R");
    else out.add("W");
  }
  return out;
}
const names = (query) => [...kindsOf(query)].join() === "W";
/** Whether `a;b` is what fits both. */
const joins = (a, b) => {
  const [x, y] = [kindsOf(a), kindsOf(b)];
  return !x.has("?") && !y.has("?") && !["W", "P", "T"].some((k) => x.has(k) && y.has(k));
};

/**
 * @param terms `{ path, value, scan }`: a place; `{ query, under, value, scan, files }`: a filter, `files` when all of
 *   them are listed; `{ id, value }`: something that is no part of a folder, like free space
 * @param askIn `(scan)` → asks the program about that scan
 * @param files whether numbers of files are counted, not sizes
 * @returns `{ value, terms, again, unclear }`; `again`: `{ inside, of }` or `{ both }` of what was there twice
 */
export async function union(terms, askIn, files) {
  const again = [];
  let unclear = false;
  const kept = [];
  const ids = new Map();
  for (const x of terms.filter((y) => y.id !== undefined)) ids.has(x.id) ? again.push({ both: [x.id] }) : (ids.set(x.id, x), kept.push(x));
  let value = kept.reduce((n, x) => n + x.value, 0);
  const add = (x) => ((value += x.value), kept.push(x));
  const amount = (said) => (files ? said.matching_files : said.matching_size_on_disk) ?? 0;

  for (const scan of new Set(terms.filter((x) => x.id === undefined).map((x) => x.scan))) {
    const ask = askIn(scan);
    const find = async (path, query) => amount(await ask("find", { path, query, limit: 1 }));
    const mine = terms.filter((x) => x.id === undefined && x.scan === scan).map((x) => ({ ...x }));
    const places = mine.filter((x) => x.path !== undefined);
    const queries = [];
    for (const x of mine.filter((y) => y.query !== undefined)) {
      if (queries.some((y) => y.query === x.query && samePath(x.under, y.under))) again.push({ both: [x.query] });
      else queries.push(x);
    }
    const all = [...places, ...(queries.every((x) => x.files) ? queries.flatMap((x) => x.files.map((y) => ({ ...y, scan }))) : [])];
    if (!(await whereHomeIs(all, ask))) unclear = true;
    const one = once(all);
    const chosen = new Set(one);
    // (one of them is enough to say it)
    const out = all.filter((y) => !chosen.has(y));
    for (const x of out.slice(0, 2)) {
      const of = one.find((y) => samePath(x.path, y.path)) ?? one.find((y) => within(x.full ?? x.path, y.full ?? y.path));
      again.push(of && !samePath(x.path, of.path) ? { inside: x.path, of: of.path } : { both: [x.path] });
    }
    if (queries.every((x) => x.files)) {
      const own = new Set(places);
      for (const x of one.filter((y) => own.has(y))) add(x);
      // (filters stay what they are, to be held against others later; their files are counted here)
      const rest = one.filter((y) => !own.has(y)).reduce((n, x) => n + x.value, 0);
      value += rest;
      kept.push(...queries);
      continue;
    }
    one.forEach(add);

    // masks for names in one place are one filter: a file that fits both is found once
    let left = [];
    for (const x of queries) {
      const same = names(x.query) && left.find((y) => names(y.query) && samePath(x.under, y.under));
      if (!same) {
        left.push(x);
        continue;
      }
      const query = `${same.query};${x.query}`;
      const both = await find(x.under, query);
      if (both < same.value + x.value) again.push({ both: [same.query, x.query] });
      Object.assign(same, { query, value: both, files: null });
    }
    // what lies in a place that is there as a whole; what a place inside shares with a filter
    const next = [];
    for (const x of left) {
      const around = one.find((p) => samePath(x.under, p.path) || within(x.under, p.path));
      if (around) {
        again.push({ inside: x.query, of: around.path });
        continue;
      }
      const inside = one.filter((p) => within(p.path, x.under));
      if (inside.length > EACH) unclear = true;
      else for (const p of inside) {
        const shared = await find(p.path, x.query);
        if (shared) (value -= shared), again.push({ both: [x.query, p.path] });
      }
      next.push(x);
    }
    // two filters: what fits both
    let pairs = 0;
    for (const [i, a] of next.entries())
      for (const b of next.slice(i + 1)) {
        const [inner, outer] = within(a.under, b.under) || samePath(a.under, b.under) ? [a, b] : [b, a];
        if (!(samePath(inner.under, outer.under) || within(inner.under, outer.under))) continue;
        const both = `${a.query};${b.query}`;
        const alternatives = names(a.query) && names(b.query);
        if (!alternatives && !joins(a.query, b.query)) {
          unclear = true;
          continue;
        }
        const at = async (path) => (alternatives ? (await find(path, a.query)) + (await find(path, b.query)) - (await find(path, both)) : find(path, both));
        // (what of it lies in a place that is there as a whole was taken off each of them already)
        let shared = await at(inner.under);
        for (const p of one.filter((y) => within(y.path, inner.under))) shared -= await at(p.path);
        if (shared) (value -= shared), pairs++, again.push({ both: [a.query, b.query] });
      }
    // (what three of them share would be taken off too often)
    if (pairs > 1 && next.length > 2) unclear = true;
    next.forEach(add);
  }
  return { value, terms: kept, again, unclear };
}

const placeOf = (x) => x.path ?? x.under;
/** Whether anything of one list may lie in anything of the other: filters by where they look. */
export const touches = (a, b) => a.some((x) => b.some((y) => (x.id !== undefined || y.id !== undefined ? x.id === y.id : x.scan === y.scan && (samePath(placeOf(x), placeOf(y)) || within(placeOf(x), placeOf(y)) || within(placeOf(y), placeOf(x))))));

/** What stands in both lists of terms, taken off both (what is left of each, and what that was): as large, too, for what a drive uses is more than what a
 *  scan of it found. */
export function cancel(plus, minus) {
  const key = (x) => (x.id !== undefined ? x.id : `${x.scan} ${x.path !== undefined ? flat(x.path) : `${flat(x.under)} ${x.query}`}`);
  const rest = [...minus];
  const left = plus.filter((x) => {
    const i = rest.findIndex((y) => key(y) === key(x) && y.value === x.value);
    if (i >= 0) rest.splice(i, 1);
    return i < 0;
  });
  return [left, rest, plus.filter((x) => !left.includes(x))];
}
