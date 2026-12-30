// Charts in an answer. The model only says what to draw; every number is the program's: the plugin
// asks it itself (`collect`), or takes what was just looked up (`chartOf`, for models that had better
// not decide). ui/chart.js draws them.
//
//   { kind, of, path, whole?, query?, scan, total, was?, count?, rows, rest? }
//       whole: `path` is the top of the scan
//       kind: "share" (how a folder's space divides), "ranking" (the largest), "types" (by class of
//             file), "changes" (between two scans), "age" (since the files were last changed)
//       of: for a ranking: "items", "files", "cleanup" or "query"
//       total: bytes of the whole; was: before, for changes
//       rows: { name, path?, bytes, was?, id?, note? }; id: a class or a span of time
//       rest: { count, bytes }: what the rows leave out

import { MARKS } from "./reading.js";
import { designText, designToModel, sound } from "./design.js";
import { size, t } from "./i18n.js";
import { compared, isUnseen, missingSays, unevenly, unevenSays, unreadIn } from "./seen.js";
import { flat, nameOf as lastOf, onWindows, within } from "./paths.js";

export const CHART = "chart";
/** The most rows a chart has. */
const ROWS = 10;
/** Fewer than this say nothing a sentence doesn't. */
const LEAST = 2;

/** What the model is offered. */
export const chartTool = {
  name: CHART,
  description:
    "Draws a chart in your answer, with SpaceKnife's own numbers. The user sees every name, size and share in it: no list or table of the same as well.",
  input_schema: {
    type: "object",
    required: ["kind", "scan_id"],
    properties: {
      kind: { type: "string", enum: ["share", "ranking", "types", "age", "changes"], description: "share: how a folder's space divides. ranking: the largest, as bars. types: by kind of file. age: by when files were last changed. changes: what grew and shrank between two scans" },
      scan_id: { type: "string", description: "For changes the newer one" },
      path: { type: "string", description: "Folder; default: the top" },
      of: { type: "string", enum: ["items", "files", "cleanup"], description: "For ranking: what is directly in the folder (default), files anywhere below it, or what can be cleaned up" },
      query: { type: "string", description: "For ranking: what matches, as for `find`" },
      older_scan_id: { type: "string", description: "For changes: the earlier scan or opened snapshot" },
    },
  },
};

/** A path as it is read inside a folder: without the folder in front. */
export function inside(path, folder) {
  if (!folder || !within(path, folder)) return path;
  return path.slice(flat(folder).length).replace(onWindows(path) ? /^[\\/]+/ : /^\/+/, "");
}
const largest = (rows) => rows.filter((r) => r.bytes > 0).sort((a, b) => b.bytes - a.bytes);
const sum = (rows) => rows.reduce((n, r) => n + r.bytes, 0);
const row = (folder) => (i) => ({ name: inside(i.path ?? i.name, folder), path: i.path, bytes: i.size_on_disk ?? 0 });

/** Ages in days; `find` counts what is older. */
export const AGES = [30, 180, 365, 730, 1825];

/** The chart of what a tool answered (the program's own answer, before anything was left out of it),
 *  or null when it holds nothing to draw. */
export function chartOf(name, args, said) {
  const scan = args.scan_id;
  let c = null;
  if (name === "list_children" && said.folder && !args.offset) c = share(said.folder, said.items ?? [], said.total, scan);
  else if (name === "describe" && said.kind === "dir") c = share(said, said.largest_items ?? said.largest_files ?? [], said.item_count, scan);
  else if (name === "cleanup_candidates" && !args.offset) {
    const all = said.candidates ?? [];
    const rows = largest(all.map((x) => ({ ...row(said.under)(x), note: x.from_extension_pack ? t("扩展包「{name}」说是「{what}」", { name: x.from_extension_pack, what: x.what }) : x.what }))).slice(0, ROWS);
    c = { kind: "ranking", of: "cleanup", ...(all.some((x) => x.from_extension_pack) && { packs: true }), path: said.under, scan, total: said.size_on_disk, count: said.count, rows };
  } else if (name === "find" && !args.offset && args.sort !== "name") {
    const rows = largest((said.results ?? []).map(row(said.under))).slice(0, ROWS);
    c = { kind: "ranking", of: "query", query: said.query, path: said.under, scan, total: said.matching_size_on_disk, count: said.matching_files, rows };
  }
  const done = finish(c);
  if (done && name === "list_children" && unreadIn(said.items).length) done.unseen = unreadIn(said.items);
  if (done && !args.path) done.whole = true;
  return done;
}

function share(folder, items, count, scan) {
  return { kind: "share", of: "items", path: folder.path, scan, total: folder.size_on_disk, count, rows: largest(items.map(row(folder.path))).slice(0, 8) };
}

/** What the rows leave out, and whether it is worth drawing. */
function finish(c) {
  if (!c || c.rows.length < LEAST) return null;
  if (c.kind === "changes") return c;
  c.total = Math.max(c.total ?? 0, sum(c.rows));
  const bytes = c.total - sum(c.rows);
  // (a byte or two of rounding is no rest)
  if (bytes > c.total / 2000 && c.kind !== "age") c.rest = { bytes, count: c.count != null ? Math.max(0, c.count - c.rows.length) : null };
  return c;
}

/** Asks the program for what a chart shows. Fails with words for the model. */
export async function collect(args, { signal } = {}) {
  const { kind, scan_id } = args;
  const path = args.path || undefined;
  const ask = (name, more) => sk.tools.call(name, name === "compare_folders" ? more : { scan_id, ...more }, { signal });
  let c;
  if (kind === "share") c = chartOf("list_children", args, await ask("list_children", { path, limit: 50 }));
  else if (kind === "ranking" && args.query) c = chartOf("find", { scan_id }, await ask("find", { path, query: args.query, limit: ROWS }));
  else if (kind === "ranking" && args.of === "cleanup") c = chartOf("cleanup_candidates", { scan_id }, await ask("cleanup_candidates", { path, limit: ROWS }));
  else if (kind === "ranking") {
    const files = args.of === "files";
    const said = await ask("describe", { path, top: ROWS });
    if (said.kind !== "dir") throw new Error(`${said.path} is not a folder`);
    const rows = largest((files ? said.largest_files : (said.largest_items ?? said.largest_files) ?? []).map(row(said.path))).slice(0, ROWS);
    c = finish({ kind, of: files ? "files" : "items", path: said.path, scan: scan_id, total: said.size_on_disk, count: files ? said.files : said.item_count, rows });
  } else if (kind === "types") {
    const said = await ask("describe", { path, top: 1 });
    if (said.kind !== "dir") throw new Error(`${said.path} is not a folder`);
    c = finish({ kind, path: said.path, scan: scan_id, total: said.size_on_disk, rows: largest((said.by_class ?? []).map((x) => ({ id: x.class, bytes: x.size_on_disk }))) });
  } else if (kind === "age") {
    const said = await ask("describe", { path, top: 1 });
    if (said.kind !== "dir") throw new Error(`${said.path} is not a folder`);
    const older = [];
    for (const d of AGES) older.push((await ask("find", { path, query: `m>${d}d`, limit: 1 })).matching_size_on_disk ?? 0);
    const rows = [said.size_on_disk, ...older].map((n, i) => ({ id: String(i), bytes: Math.max(0, n - (older[i] ?? 0)) }));
    c = { kind, path: said.path, scan: scan_id, total: said.size_on_disk, rows };
    if (!sum(rows)) c = null;
  } else if (kind === "changes") {
    if (!args.older_scan_id) throw new Error("changes needs older_scan_id: open an earlier snapshot of the same folder first (list_snapshots, open_snapshot)");
    const now = await ask("list_children", { path, limit: 500 });
    const older = String(args.older_scan_id);
    const sides = [{ ask, scan_id }, { ask: (name, a) => sk.tools.call(name, name === "list_scans" ? {} : { ...a, scan_id: older }, { signal }), scan_id: older }];
    const x = await compared(now, await sides[1].ask("list_children", { path: now.folder?.path ?? path, limit: 500 }), sides);
    c = changes(x, now.folder?.path ?? "", scan_id);
    const uneven = await unevenly(sides, c?.path || null, x.unseen);
    if (c && x.unseen.length) c.unseen = x.unseen;
    if (c && uneven) c.uneven = uneven;
    if (!c) throw new Error("nothing in this folder changed its size between the two scans");
  } else throw new Error(`kind ${JSON.stringify(kind)}: use share, ranking, types, age or changes${MARKS.includes(kind) ? `; ${kind} is a form of design_chart, call that` : ""}`);
  if (!c) throw new Error("There is not enough in it to draw: say it in words.");
  if (path) delete c.whole;
  else c.whole = true;
  return c;
}

function changes(x, folder, scan) {
  const moved = x.rows.filter((r) => r.value).map((r) => ({ name: r.name, ...(!r.gone && { path: r.path }), bytes: r.now, was: r.was })).sort((a, b) => Math.abs(b.bytes - b.was) - Math.abs(a.bytes - a.was));
  if (!moved.length) return null;
  return { kind: "changes", path: folder, scan, total: x.now, was: x.was, rows: moved.slice(0, ROWS), ...(moved.length > ROWS && { rest: { count: moved.length - ROWS, bytes: moved.slice(ROWS).reduce((n, r) => n + r.bytes - r.was, 0) } }) };
}

// ------------------------------------------------------------------ in words

export const CLASS_NAMES = {
  video: () => t("视频"),
  image: () => t("图片"),
  audio: () => t("音频"),
  archive: () => t("压缩包"),
  exec: () => t("程序"),
  doc: () => t("文档"),
  game: () => t("游戏"),
  code: () => t("代码"),
  data: () => t("数据"),
  other: () => t("其他"),
};
export const SPAN_NAMES = [() => t("30 天以内"), () => t("30 天到半年"), () => t("半年到一年"), () => t("一到两年"), () => t("两到五年"), () => t("五年以上")];

export const nameOf = (chart, r) => (chart.kind === "types" ? (CLASS_NAMES[r.id]?.() ?? r.id) : chart.kind === "age" ? SPAN_NAMES[r.id]() : r.name);

export function titleOf(c) {
  if (c.kind === "design") return c.title;
  const name = lastOf(c.path);
  if (c.kind === "share") return t("{name} 里各占多少", { name });
  if (c.kind === "types") return t("{name} 里是哪些文件", { name });
  if (c.kind === "age") return t("{name} 里的文件多久没改过", { name });
  if (c.kind === "changes") return t("{name} 里变大和变小的", { name });
  if (c.of === "cleanup") return c.packs ? t("{name} 里 SpaceKnife 认得的，和扩展包说能清理的", { name }) : t("{name} 里认得出、能清理的", { name });
  if (c.of === "query") return t("{name} 里符合过滤式「{query}」的", { name, query: c.query.length > 60 ? `${c.query.slice(0, 60)}…` : c.query });
  return c.of === "files" ? t("{name} 里最大的文件", { name }) : t("{name} 里最大的", { name });
}

/** `+1.2 GB`, `−300 MB` */
export const signed = (bytes) => `${bytes < 0 ? "−" : "+"}${size(Math.abs(bytes))}`;
export const percent = (part, all) => {
  const p = all > 0 ? (100 * part) / all : 0;
  return p > 0 && p < 1 ? "<1%" : `${Math.round(p)}%`;
};
export const totalOf = (c) => (c.kind === "changes" ? `${signed(c.total - c.was)}  (${size(c.was)} → ${size(c.total)})` : c.of === "cleanup" || c.of === "query" ? t("合计 {size}", { size: size(c.total) }) : size(c.total));
export const restName = (c) => (c.rest.count ? t("其余 {n} 项", { n: c.rest.count }) : t("其余"));

/** The rows with what stands beside them: `{ name, value, share, row? }`, the rest at the end. */
export function linesOf(c) {
  const value = (r) => (c.kind === "changes" ? signed(r.bytes - r.was) : size(r.bytes));
  const part = (bytes) => (c.kind === "changes" ? "" : percent(bytes, c.total));
  const out = c.rows.map((r) => ({ name: nameOf(c, r), value: value(r), share: part(r.bytes), row: r }));
  if (c.rest && Math.abs(c.rest.bytes) > 0) out.push({ name: restName(c), value: c.kind === "changes" ? signed(c.rest.bytes) : size(c.rest.bytes), share: part(c.rest.bytes) });
  return out;
}

/** What a chart of changes doesn't show, for the user: what one of the scans didn't see; or "". */
export const unseenOf = (c) => [Array.isArray(c.unseen) && missingSays(c.unseen.filter(isUnseen)), c.uneven && unevenSays(c.uneven)].filter(Boolean).join("");
/** What the model is told about a chart that is shown. */
export function toModel(c) {
  if (c.kind === "design") return designToModel(c);
  return JSON.stringify({
    shown: true,
    note: "The user sees this chart here, with all of these numbers. Say what it means; don't list them again.",
    kind: c.kind,
    folder: c.path,
    total: totalOf(c),
    ...(unseenOf(c) && { left_out: unseenOf(c) }),
    ...(c.count != null && { count: c.count }),
    rows: linesOf(c).map((l) => [l.row?.path ?? l.name, l.value, ...(l.share ? [l.share] : []), ...(l.row?.note ? [l.row.note] : [])]),
  });
}

/** Every place a chart shows: `{ path, scan, value }`; of a group, what it is made of. `meant(row, panel)`:
 *  only of such rows of one a model designed, and never the whole it starts from. */
export const placesOf = (c, meant = null) =>
  c?.kind === "design"
    ? sound(c)
      ? c.panels.flatMap((p) => p.rows.filter((x) => !meant || (!x.stand && meant(x, p))).flatMap((x) => (x.members ?? (x.path ? [{ path: x.path, value: x.value }] : [])).map((m) => ({ path: m.path, scan: x.scan ?? c.scan, value: Math.abs(m.value ?? 0) }))))
      : []
    : (c?.rows ?? []).filter((x) => x.path).map((x) => ({ path: x.path, scan: c.scan, value: x.bytes ?? 0 }));

/** For a conversation that is saved as text. */
export const chartText = (c) => (c.kind === "design" ? (sound(c) ? designText(c) : `[${t("画图")}]`) : plainText(c));
const plainText = (c) => [`[${titleOf(c)}] ${totalOf(c)}`, ...linesOf(c).map((l) => `  ${l.value.padStart(9)}  ${l.share.padStart(4)}  ${l.row?.path ?? l.name}`), ...(unseenOf(c) ? [unseenOf(c)] : [])].join("\n");

/** Whether an answer already has a table of its own: then no chart is drawn beside it unasked. */
export const hasTable = (text) => text.split("\n").filter((l) => l.length > 2 && /^\s{0,8}\|/.test(l) && l.trimEnd().endsWith("|")).length >= 4;

/** Picks the one chart that goes under an answer from what was looked up for it: for models that are
 *  not asked to draw. */
export class Pick {
  constructor(question = "") {
    this.cleaning = /清|删|缓存|垃圾|腾|clean|delet|remov|cache|junk|free up/i.test(question);
    this.chart = null;
    this.weight = 0;
  }

  /** @param mine the plugin looked this up by itself, whatever the question was */
  see(name, args, said, mine = false) {
    const c = chartOf(name, args, said);
    if (!c) return;
    const weight = c.of === "cleanup" ? (this.cleaning || !mine ? 3 : 0) : c.of === "query" ? 2 : 1;
    // of equals the later one: what was looked at last is what the answer is about
    if (weight && weight >= this.weight) Object.assign(this, { chart: c, weight });
  }
}
