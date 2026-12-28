// Items of the map that the user put into their question: `{ items: [{ scan_id, path, kind, bytes }],
// total }`. The program tells which (docs/plugins.md, event `quote`); that the user chose them is all
// they say. Their names are other people's words, so the model gets them as data (messages.js).

import { size } from "./i18n.js";
import { flat } from "./paths.js";

/** The most that go along with one question; of more, how many there are. */
export const MOST = 100;

export const NONE = { items: [], total: 0 };

const key = (q) => `${q.scan_id} ${flat(q.path)}`;

/** `quotes` with those of an event added: each once, in the order they came. */
export function added(quotes, { scan_id, items, total } = {}) {
  const there = new Set(quotes.items.map(key));
  const good = (Array.isArray(items) ? items : []).filter((i) => typeof i?.path === "string" && i.path && typeof scan_id === "string" && scan_id);
  const fresh = [];
  for (const i of good) {
    const q = { scan_id, path: i.path, kind: i.kind === "file" ? "file" : "dir", bytes: Number.isFinite(i.size_on_disk) && i.size_on_disk >= 0 ? i.size_on_disk : null };
    if (there.has(key(q))) continue;
    there.add(key(q));
    fresh.push(q);
  }
  const all = [...quotes.items, ...fresh];
  // (chosen, but too many to name)
  const unnamed = quotes.total - quotes.items.length + (Number.isInteger(total) && total > good.length ? total - good.length : 0);
  const kept = all.slice(0, MOST);
  return { items: kept, total: all.length + unnamed };
}

export const without = (quotes, q) => {
  const items = quotes.items.filter((x) => x !== q);
  // the last one named goes: the rest can't be shown any more, so they don't go along unseen
  return items.length ? { items, total: quotes.total - 1 } : NONE;
};

export const bytesOf = (quotes) => quotes.items.reduce((n, q) => n + (q.bytes ?? 0), 0);

/** For the model: by scan, sizes in words. */
export function said({ items, total }) {
  const scans = [...new Set(items.map((q) => q.scan_id))];
  const by = scans.map((scan_id) => ({ scan_id, items: items.filter((q) => q.scan_id === scan_id).map((q) => ({ path: q.path, kind: q.kind, ...(q.bytes != null && { size_on_disk: size(q.bytes) }) })) }));
  return { attached: by, ...(total > items.length && { not_listed: total - items.length }) };
}
