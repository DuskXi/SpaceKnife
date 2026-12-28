// Places as areas of a disk that can be put together and taken from each other (calc.js). One lies in another or they
// have nothing in common, so what any of it comes to is exact: an area is a few folders and files, each with whether it
// is in or out, and what lies further down goes by the closest one above it.
//
// An amount has three of them: `R`, what is in it; `N`, what was taken from it and never was in it (a folder less another
// one: how much larger it is); `O`, what was in it and was taken out, which can't be taken out twice.

import { whereHomeIs } from "./design.js";
import { flat, onWindows } from "./paths.js";

const folded = (path) => /^~(?:[\\/]|$)/.test(path);
/** The keys of a node and of all that is around it, the closest first. A drive, as what is used of it, lies around
 *  its top folder: a scan of it may have found less. */
function chain(x) {
  if (x.id !== undefined) return [x.id];
  const path = x.full ?? x.path;
  const at = flat(path).split(onWindows(path) ? /\\+/ : "/").filter(Boolean);
  const out = [];
  for (let n = at.length; n >= 0; n--) {
    const key = `${x.scan}\n${at.slice(0, n).join("\n")}`;
    if (!(x.drive && n === at.length)) out.push(key);
    out.push(`drive ${key}`);
  }
  return out;
}
const placed = (x) => (x.up ? x : { ...x, up: chain(x) });

/** Whether a node is in an area; `strict`: by what is around it only. */
function inside(area, x, strict = false) {
  for (let i = strict ? 1 : 0; i < x.up.length; i++) {
    const at = area.get(x.up[i]);
    if (at) return at.in;
  }
  return false;
}
const areaOf = (nodes) => new Map(nodes.map((x) => { const p = placed({ in: true, ...x }); return [p.up[0], p]; }));
/** `f(in a, in b)` for every spot of two areas. */
function both(a, b, f) {
  const out = new Map();
  for (const x of [...new Map([...a, ...b]).values()].sort((p, q) => p.up.length - q.up.length)) {
    const is = f(inside(a, x), inside(b, x));
    if (is !== inside(out, x, true)) out.set(x.up[0], { ...x, in: is });
  }
  return out;
}
const or = (a, b) => (!a.size ? b : !b.size ? a : both(a, b, (x, y) => x || y));
const take = (a, b) => (!a.size || !b.size ? a : both(a, b, (x, y) => x && !y));
const and = (a, b) => (!a.size || !b.size ? new Map() : both(a, b, (x, y) => x && y));
const sizeOf = (area) => {
  let n = 0;
  for (const x of area.values()) if (x.in !== inside(area, x, true)) n += x.in ? x.value : -x.value;
  return n;
};

const NONE = new Map();
/** The area of some places, `{ path, value, scan, full?, drive? }`, or things that are in no folder, `{ id, value }`. */
export const amountOf = (nodes) => ({ R: areaOf(nodes), N: NONE, O: NONE });
export const worthOf = (a) => sizeOf(a.R) - sizeOf(a.N);
export const negative = (a) => ({ R: a.N, N: a.R, O: NONE });
/** Whether it is nothing but some places, none of which has a hole. */
export const simple = (a) => !a.N.size && [...a.R.values()].every((x) => x.in);
/** What was taken from it without having been in it: its first place, or null. */
export const astray = (a) => [...a.N.values()].find((x) => x.in && x.path !== undefined) ?? null;
/** What says which places it is made of, as one text; null where that can't be said. */
export const nameOf = (a) => (simple(a) && [...a.R.keys()].every((k) => typeof k === "string") ? [...a.R.keys()].sort().join("|") : null);

/** The area of some places without others, as they were kept with a conversation. */
export function less(nodes, others) {
  const [a, b] = [amountOf(nodes).R, amountOf(others).R];
  const R = take(a, b);
  return { R, N: take(b, a), O: take(and(a, b), R) };
}
/** Whether two amounts are the same places, as far as they take any space. */
export const same = (a, b) => ["R", "N", "O"].every((k) => !sizeOf(take(a[k], b[k])) && !sizeOf(take(b[k], a[k])));
/** How many scans it is about. */
export const scansIn = (a) => new Set([a.R, a.N, a.O].flatMap((x) => [...x.values()]).map((x) => x.scan).filter((x) => x !== undefined)).size;
/** The first place of `a` that isn't in `b`, or null; also when it can't be told. */
export function outside(a, b) {
  if (![...b.R.values()].some((x) => x.path !== undefined)) return null;
  const x = [...a.R.values()].find((y) => y.in && y.path !== undefined && !inside(b.R, y));
  return !x || (folded(x.path) && !x.full) ? null : x.path;
}

/** Places in the user's folder and others are held against each other by where that folder is; false: that isn't known. */
async function located(amounts, askIn) {
  const areas = amounts.flatMap((a) => [a.R, a.N, a.O]);
  const nodes = areas.flatMap((x) => [...x.values()]).filter((x) => x.path !== undefined);
  let known = true;
  let moved = false;
  for (const scan of new Set(nodes.map((x) => x.scan))) {
    const mine = nodes.filter((x) => x.scan === scan);
    if (!mine.some((x) => folded(x.path) && !x.full) || !mine.some((x) => !folded(x.path))) continue;
    if (await whereHomeIs(mine, askIn(scan))) moved = true;
    else known = false;
  }
  const again = (area) => (area.size ? areaOf([...area.values()].map(({ up: _, ...x }) => x)) : area);
  return { known, all: moved ? amounts.map((a) => ({ R: again(a.R), N: again(a.N), O: again(a.O) })) : amounts };
}

/** Which place of `b` is in `a` already, for a sentence: `{ inside, of }` or `{ both }`; `more`: not the only one. */
function twice(a, b) {
  let found = null;
  for (const [x, y] of [[b, a], [a, b]])
    for (const n of x.values()) {
      if (!n.in || inside(x, n, true) || !inside(y, n)) continue;
      const around = n.up.find((k) => y.has(k));
      if (x === a && around === n.up[0]) continue; // (said already, the other way round)
      if (found) return { ...found, more: true };
      const of = y.get(around);
      found = around === n.up[0] || of.path === undefined ? { both: [n.path ?? String(n.id)] } : { inside: n.path, of: of.path };
    }
  return found;
}

/** Amounts put together, everything once: `{ amount, again, known }`. */
export async function together(amounts, askIn) {
  const { known, all } = await located(amounts, askIn);
  // (only places, nothing taken from any: all at once)
  if (all.every((a) => simple(a) && !a.O.size)) {
    const R = new Map();
    let again = null;
    const said = (x) => (again = again ? { ...again, more: true } : x);
    for (const a of all) for (const [k, x] of a.R) R.has(k) ? said({ both: [x.path ?? String(x.id)] }) : R.set(k, x);
    for (const [k, x] of [...R]) {
      const around = x.up.slice(1).find((u) => R.has(u));
      if (around === undefined) continue;
      said({ inside: x.path, of: R.get(around).path });
      R.delete(k);
    }
    return { amount: { R, N: NONE, O: NONE }, again, known };
  }
  let amount = all[0];
  let again = null;
  for (const b of all.slice(1)) {
    const a = amount;
    again ??= twice(a.R, b.R);
    const R = or(take(a.R, b.N), take(b.R, a.N));
    // (what this very sum lost before isn't lost again; what the other side took from itself is its own affair)
    const N = or(take(a.N, b.R), take(take(b.N, a.R), a.O));
    amount = { R, N, O: take(or(or(a.O, b.O), or(and(a.R, b.N), and(b.R, a.N))), R) };
  }
  return { amount, again, known };
}
