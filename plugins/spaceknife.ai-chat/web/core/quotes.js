// What the user pointed at on the map and put into their question (docs/plugins.md, section 5.5, event `quote`):
// `{ items, total }`. The program says what it is; that the user chose it is all they say. Names are other people's words,
// so the model gets all of it as data (messages.js).
//
// An item is a file or a folder, `{ scan_id, path, kind, bytes, files?, modified?, about?, if_deleted? }`, or something that has
// no path of its own, by `kind`:
//   view     all that the map showed: `path` the folder, `view`: how it was drawn
//   rest     the many small things of a folder that the map draws as one block: `in`, `count`
//   class    all files of one kind in a folder: `in`, `class`, `files`
//   special  `name`: free or unknown space; `in`: the folder that was shown
// Each knows the filter that was on (`filter`), and when a snapshot was made (`snapshot_of`).

import { CLASS_NAMES } from "./charts.js";
import { count, size, t } from "./i18n.js";
import { flat, nameOf, samePath, within } from "./paths.js";

/** The most that go along with one question; of more, how many there are. */
export const MOST = 100;

export const NONE = { items: [], total: 0 };

const text = (x, most = 32_768) => (typeof x === "string" && x && x.length <= most ? x : null);
const amount = (n) => (Number.isFinite(n) && n >= 0 ? n : null);
/** Only those that say something. */
const some = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
const day = (x) => (typeof x === "string" && Number.isFinite(Date.parse(x)) ? x.slice(0, 10) : null);

/** Where it is: its own path, or that of the folder it is in; undefined: in no folder. */
export const placeOf = (q) => q.path ?? q.in;
const key = (q) => JSON.stringify([q.scan_id, q.path && q.kind !== "view" ? "" : q.kind, placeOf(q) ? flat(placeOf(q)) : "", q.class ?? q.name ?? ""]);

/** An item of an event as it is kept, or null. */
function itemOf(i, event) {
  const bytes = amount(i?.size_on_disk);
  const path = text(i?.path);
  if (path) {
    const about = text(i.about?.what, 400) && some({ what: i.about.what, cleanup: text(i.about.cleanup, 40), from_extension_pack: text(i.about.from_extension_pack, 200) });
    const more = some({ files: amount(i.files), modified: day(i.modified), about: about || null, if_deleted: text(i.location?.if_deleted, 1000) });
    if (event.from !== "view") return { path, kind: ["file", "link", "other"].includes(i.kind) ? i.kind : "dir", bytes, ...more };
    const v = event.view ?? {};
    return { path, kind: "view", bytes, ...more, view: some({ visual: text(v.visual, 60), levels: amount(v.levels), color_mode: text(v.color_mode, 60) }) };
  }
  const at = text(i?.in);
  if (i?.kind === "rest" && at) return { kind: "rest", in: at, bytes, ...some({ count: amount(i.count) }) };
  if (i?.kind === "class" && at && text(i.class, 200)) return { kind: "class", in: at, class: i.class, bytes, ...some({ files: amount(i.files) }) };
  return null;
}

/** `quotes` with those of an event added: each once, in the order they came. */
export function added(quotes, event) {
  const { scan_id, items, total, from, special } = event ?? {};
  if (!text(scan_id, 200)) return quotes;
  const frame = { scan_id, ...some({ filter: text(event.filter, 4096), filter_syntax: event.filter_syntax === "skf" ? null : text(event.filter_syntax, 40), snapshot_of: day(event.snapshot_of) }) };
  const list = Array.isArray(items) ? items : [];
  const good =
    from === "special"
      ? ["free", "unknown"].includes(special?.name) ? [{ kind: "special", name: special.name, ...some({ in: text(list[0]?.path) }), bytes: amount(special.size_on_disk) }] : []
      : list.map((i) => itemOf(i, event)).filter(Boolean);
  const all = [...quotes.items];
  for (const i of good) {
    const q = { scan_id, ...i, ...frame };
    const at = all.findIndex((x) => key(x) === key(q));
    // (the same once more: what is said of it now is newer)
    if (at < 0) all.push(q);
    else all[at] = { ...q, ...(q.path && { path: all[at].path }) };
  }
  // (chosen, but too many to name)
  const unnamed = quotes.total - quotes.items.length + (from !== "special" && Number.isInteger(total) && total > good.length ? total - good.length : 0);
  return { items: all.slice(0, MOST), total: all.length + unnamed };
}

/** The same without what says where the user is: the filter, and the folder they were in when they pointed at free or
 *  unknown space. For when they said not to send that: what they pointed at goes along, no more. */
export const unplaced = (quotes) => ({ ...quotes, items: quotes.items.map(({ filter: _f, filter_syntax: _s, ...q }) => { if (q.kind === "special") delete q.in; return q; }) });

export const without = (quotes, q) => {
  const items = quotes.items.filter((x) => x !== q);
  // the last one named goes: the rest can't be shown any more, so they don't go along unseen
  return items.length ? { items, total: quotes.total - 1 } : NONE;
};

/** How large they are together: what lies in another one only once, free space not at all. */
export function bytesOf({ items }) {
  const real = items.filter((q) => q.kind !== "special");
  const inOther = (q, i) => real.some((p, k) => p !== q && p.path && p.scan_id === q.scan_id && placeOf(q) && (within(placeOf(q), p.path) || (samePath(placeOf(q), p.path) && (!q.path || k < i))));
  return real.reduce((n, q, i) => n + (inOther(q, i) ? 0 : (q.bytes ?? 0)), 0);
}

/** What stands on the tag of an item, for the user. */
export function nameFor(q) {
  const at = placeOf(q) ? nameOf(placeOf(q)) : "";
  if (q.kind === "view") return t("整个画面：{folder}", { folder: at });
  if (q.kind === "rest") return q.count == null ? t("{folder} 里零碎的", { folder: at }) : t("{folder} 里零碎的 {n} 项", { folder: at, n: count(q.count) });
  if (q.kind === "class") return t("{folder} 里的{kind}", { folder: at, kind: Object.hasOwn(CLASS_NAMES, q.class) ? CLASS_NAMES[q.class]() : q.class });
  if (q.kind === "special") {
    const what = q.name === "free" ? t("可用空间") : t("未知空间");
    return at ? t("{what}（在看 {folder}）", { what, folder: at }) : what;
  }
  return at;
}

const SAYS = {
  view: "all that the map showed: this folder",
  rest: "the many small things in this folder that the map draws as one block",
  class: "all files of one kind in this folder",
  free: "the free space of the drive",
  unknown: "space that is used on the drive and that the scan found no files for",
};
/** For the model: by scan and by what was on the map, sizes in words. */
export function said({ items, total }) {
  const groups = new Map();
  for (const q of items) {
    const frame = { scan_id: q.scan_id, ...some({ snapshot_of: q.snapshot_of, filter_on_the_map: q.filter, filter_syntax: q.filter_syntax }) };
    const at = JSON.stringify(frame);
    if (!groups.has(at)) groups.set(at, { ...frame, items: [] });
    const { scan_id: _, filter: _f, filter_syntax: _s, snapshot_of: _o, bytes, kind, view, name, ...rest } = q;
    const what = SAYS[kind === "special" ? name : kind];
    groups.get(at).items.push({ ...(what ? { what } : {}), ...(q.path && { path: q.path }), ...(what ? {} : { kind }), ...(bytes != null && { size_on_disk: size(bytes) }), ...rest, ...(view && Object.keys(view).length && { drawn_as: view }) });
  }
  return { attached: [...groups.values()], ...(total > items.length && { not_listed: total - items.length }) };
}
