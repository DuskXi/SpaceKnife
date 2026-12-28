// The numbers the charts show, without how they are drawn. `chosen` is what choose() gives.

import { DAY } from "./choose.js";
import { FAMILIES } from "./kinds.js";
import { lastWork } from "./dates.js";

/** Where one stretch of "not worked on for so long" ends and the next begins, in days. */
export const AGES = [0, 7, 30, 90, 180, 365, 730, Infinity];

const ORDER = Object.values(FAMILIES).flat();
export const familyOf = (kind) => Object.keys(FAMILIES).find((f) => FAMILIES[f].includes(kind.id));
/** The place of a kind among those of the same tools: they share a hue, and differ in how strong it is. */
export const placeIn = (kind) => FAMILIES[familyOf(kind)].indexOf(kind.id);
/** Kinds with their bytes in the order that never changes, so that a colour stays where it is. */
export const inOrder = (kinds) => [...kinds].sort((a, b) => ORDER.indexOf(a[0].id) - ORDER.indexOf(b[0].id));

export const daysOf = (p, now = Date.now()) => (lastWork(p) === null ? null : Math.max(0, (now - lastWork(p)) / DAY));

/** How much was last worked on when: `columns` of { from, to (days), size, n }; `unknown`: how many projects
 *  tell nothing about it. */
export function byAge(chosen, now = Date.now()) {
  const columns = AGES.slice(1).map((to, i) => ({ from: AGES[i], to, size: 0, n: 0 }));
  let unknown = 0;
  for (const c of chosen) {
    const days = daysOf(c.project, now);
    if (days === null) unknown++;
    else {
      const column = columns.find((x) => days < x.to);
      column.size += c.size;
      column.n++;
    }
  }
  return { columns, unknown };
}

/** What the ticked and the listed take of the drive they are on, or of the scan where the drive isn't known:
 *  { parts: [[id, bytes]…], whole, after: what is free once the ticked are gone, or null }.
 *  @param o bytes: `all` that is listed, `chosen` of it; `scan`: all of the scan; `drive`: { total, free } */
export function roomOf({ all, chosen, scan, drive }) {
  const listed = Math.max(all, chosen); // (what isn't sure can be ticked, too)
  const whole = drive ? drive.total : scan;
  const rest = Math.max(0, whole - (drive?.free ?? 0) - listed);
  return { parts: [["chosen", chosen], ["made", listed - chosen], ["rest", rest], ...(drive ? [["free", drive.free]] : [])], whole, after: drive ? Math.min(drive.total, drive.free + chosen) : null };
}

/** A logarithmic axis: `at(value)` is 0…1 along it, `value(at)` the way back. */
export function axis(from, to) {
  const [a, b] = [Math.log(from), Math.log(to)];
  return { from, to, at: (v) => Math.min(1, Math.max(0, (Math.log(Math.max(v, from)) - a) / (b - a))), value: (at) => Math.exp(a + at * (b - a)) };
}

/** The dots of size against age: { c (what choose() gave), x, y } from 0 to 1, and the axes. */
export function dots(chosen, now = Date.now()) {
  const known = chosen.map((c) => ({ c, days: daysOf(c.project, now) })).filter((d) => d.days !== null);
  const most = (list) => list.reduce((n, v) => Math.max(n, v), 0);
  const x = axis(1, Math.max(400, most(known.map((d) => d.days)) * 1.15));
  const sizes = known.map((d) => d.c.size);
  const y = axis(sizes.reduce((n, v) => Math.min(n, v), 2 ** 30) / 2, Math.max(2 ** 31, most(sizes) * 1.4));
  return { x, y, dots: known.map((d) => ({ ...d, x: x.at(d.days), y: y.at(d.c.size) })) };
}

/** What a box on that chart stands for as a filter: an edge that lies on the end of an axis is none. */
export function boxOf({ x, y }, [left, right], [bottom, top]) {
  const END = 0.004;
  return {
    idle: left <= END ? 0 : x.value(left), until: right >= 1 - END ? Infinity : x.value(right),
    size: bottom <= END ? 0 : Math.round(y.value(bottom)), most: top >= 1 - END ? Infinity : Math.round(y.value(top)),
  };
}
