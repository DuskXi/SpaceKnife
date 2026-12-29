// What of the result is listed, in which order, and what a quick selection takes.

export const DAY = 86_400_000;

/** When a project was last in use, from its dates (look.js): `last`: when anything was written in it or in the
 *  repository around it, but for what version control keeps; `changed`: when its sources were, and which
 *  `file` that was; `made`: when a tool wrote what it makes, and `around`: when anything else in the
 *  repository was written, each only when that was later; `blind`: these may be wrong, as something could not
 *  be read, or (`missing`) the program had no answer for all of it: "cut", it was too much, or "failed". So it is its sources, what tools made in it or the repository around it, whichever was written last; null: not known,
 *  and it never counts as old. */
export const lastWork = (p) => (p.blind ? null : (p.last ?? null));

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

/** What each kind takes, largest first: [kind, bytes]. */
export function byKind(items) {
  const sums = new Map();
  for (const i of items) sums.set(i.kind, (sums.get(i.kind) ?? 0) + i.size);
  return [...sums].sort((a, b) => b[1] - a[1]);
}
