// What of the result is listed, in which order, and what a quick selection takes.

import { lastWork } from "./look.js";

export const DAY = 86_400_000;
export const NO_FILTER = { idle: 0, kind: "", size: 0, sort: "size" };

/** Whether nothing was written in a project for some days: neither its sources, nor what tools made in
 *  it, nor the repository around it. One whose dates aren't known never counts as such. */
export const isIdle = (p, days, now = Date.now()) => lastWork(p) !== null && now - lastWork(p) >= days * DAY;

/** The projects a filter lets through, with those of their folders it does; largest first, or longest
 *  unused, or by name. */
export function choose(projects, { idle, kind, size, sort }, now = Date.now()) {
  const out = [];
  for (const p of projects) {
    if (idle && !isIdle(p, idle, now)) continue;
    const items = p.items.filter((i) => !kind || i.kind.id === kind);
    const sum = items.reduce((n, i) => n + i.size, 0);
    if (items.length && sum >= size) out.push({ project: p, items, size: sum });
  }
  const last = (x) => lastWork(x.project) ?? Infinity;
  const orders = {
    size: (a, b) => b.size - a.size,
    idle: (a, b) => last(a) - last(b) || b.size - a.size,
    name: (a, b) => a.project.name.localeCompare(b.project.name),
  };
  return out.sort(orders[sort]);
}

/** What each kind takes, largest first: [kind, bytes]. */
export function byKind(items) {
  const sums = new Map();
  for (const i of items) sums.set(i.kind, (sums.get(i.kind) ?? 0) + i.size);
  return [...sums].sort((a, b) => b[1] - a[1]);
}
