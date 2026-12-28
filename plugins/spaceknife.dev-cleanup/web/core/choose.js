// What of the result is listed, in which order, and what a quick selection takes.

import { lastWork } from "./dates.js";

export const DAY = 86_400_000;
/** Not worked on for `idle` to `until` days, `size` to `most` bytes, and one kind only. */
export const NO_FILTER = { idle: 0, until: Infinity, kind: "", size: 0, most: Infinity, sort: "size" };

/** Whether nothing was written in a project for some days: neither its sources, nor what tools made in
 *  it, nor the repository around it. One whose dates aren't known never counts as such. */
export const isIdle = (p, days, now = Date.now()) => lastWork(p) !== null && now - lastWork(p) >= days * DAY;

/** The projects a filter lets through, with those of their folders it does; largest first, or longest
 *  unused, or by name. */
export function choose(projects, { idle, until, kind, size, most, sort }, now = Date.now()) {
  const out = [];
  for (const p of projects) {
    if (idle && !isIdle(p, idle, now)) continue;
    if (until !== Infinity && (lastWork(p) === null || isIdle(p, until, now))) continue;
    const items = p.items.filter((i) => !kind || i.kind.id === kind);
    const sum = items.reduce((n, i) => n + i.size, 0);
    if (items.length && sum >= size && sum <= most) out.push({ project: p, items, size: sum });
  }
  const last = (x) => lastWork(x.project) ?? Infinity;
  const orders = {
    size: (a, b) => b.size - a.size,
    idle: (a, b) => last(a) - last(b) || b.size - a.size,
    name: (a, b) => a.project.name.localeCompare(b.project.name),
  };
  return out.sort(orders[sort]);
}

/** While more is still being found, what is shown stays in its order: what is new comes before the first
 *  that is smaller. `shown`: the projects as they stand now, from the top. */
export function steady(chosen, shown) {
  const rank = new Map(shown.map((p, i) => [p, i]));
  const out = chosen.filter((c) => rank.has(c.project)).sort((a, b) => rank.get(a.project) - rank.get(b.project));
  for (const c of chosen) {
    if (rank.has(c.project)) continue;
    const at = out.findIndex((x) => x.size < c.size);
    out.splice(at < 0 ? out.length : at, 0, c);
  }
  return out;
}

/** What each kind takes, largest first: [kind, bytes]. */
export function byKind(items) {
  const sums = new Map();
  for (const i of items) sums.set(i.kind, (sums.get(i.kind) ?? 0) + i.size);
  return [...sums].sort((a, b) => b[1] - a[1]);
}
