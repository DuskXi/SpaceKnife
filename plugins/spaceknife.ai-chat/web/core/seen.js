// What a scan can say of a place that isn't in it. "Not there" and "not looked at" are two things: a folder on a drive that
// wasn't scanned, or one that couldn't be read, may be as large as ever. Only what a scan looked for and didn't find counts
// as gone; of the rest it isn't known how large it is, so it is in no chart and no sum, and that is said.

import { t } from "./i18n.js";
import { isLost } from "./lost.js";
import { nameOf, onWindows, samePath, within } from "./paths.js";

/** Why a scan doesn't know what is in something it lists, or null: `denied` (it couldn't be read), `unfinished`, `entered`
 *  (another drive is mounted there, or it is only online: the scan didn't go in). */
export function closed(item) {
  const flags = item?.flags ?? [];
  if (flags.includes("access_denied") || flags.includes("error")) return "denied";
  if (flags.includes("pending")) return "unfinished";
  return item?.location?.not_scanned ? "entered" : null;
}

const WHY = {
  outside: [(p) => `this scan didn't look at ${p}`, (x) => t("{when}没有扫 {path}", x)],
  denied: [(p) => `this scan couldn't read ${p}`, (x) => t("{when}没能读 {path}", x)],
  unfinished: [(p) => `this scan wasn't finished, ${p} may not be all there`, (x) => t("{when}没有扫完，{path} 有多大说不准", x)],
  entered: [(p) => `this scan didn't go into ${p}`, (x) => t("{when}没有进 {path} 里面去扫", x)],
};
/** For the user: `x` as `{ why, path, older }`, `older`: it is the earlier scan that doesn't know. */
export const unseenSays = (x) => WHY[x.why][1]({ path: x.path, when: x.older ? t("以前那次") : t("这次") });
/** For the model, and with what the user is told of it. */
export const unseenError = (x) => Object.assign(new Error(`${WHY[x.why][0](JSON.stringify(x.path))}${x.older ? " (the earlier scan)" : ""}: how large it is there isn't known, it is not 0. Leave it out and say so`), { unseen: x });
/** Whether something is what `unseenSays` can put into words (charts are kept with a conversation). */
export const isUnseen = (x) => Object.hasOwn(WHY, x?.why) && typeof x.path === "string";

const above = (path) => {
  const cut = path.replace(onWindows(path) ? /[\\/]+[^\\/]+[\\/]*$/ : /\/+[^/]+\/*$/, "");
  if (cut === path) return null;
  return /^[A-Za-z]:$/.test(cut) ? `${cut}\\` : cut || "/";
};
/** How a scan stands: `{ done, unread }`, `unread`: how many folders it couldn't read. */
export async function stateOf(ask, scan_id) {
  const { scans = [] } = await ask("list_scans", {}).catch((e) => {
    if (e?.name === "AbortError" || e?.gone || e?.spent) throw e;
    return {};
  });
  const x = scans.find((y) => y.scan_id === scan_id);
  return { done: !x?.state || x.state === "done", unread: x?.unreadable_folders ?? 0 };
}
/** Why a scan that doesn't have a place can't say that it is gone, or null when it can: the folder around it was read, and
 *  it wasn't there. */
export async function whyMissing(ask, scan_id, path) {
  if (!(await stateOf(ask, scan_id)).done) return "unfinished";
  for (let at = above(path); at !== null; at = above(at)) {
    let said;
    try {
      said = await ask("describe", { path: at, top: 1 });
    } catch (e) {
      if (!isLost(e)) throw e;
      continue;
    }
    if ((said.not_scanned ?? []).some((x) => samePath(path, x.path) || within(path, x.path))) return "entered";
    return closed(said);
  }
  return "outside";
}

/** So many of those that one list was too short for are looked up one by one. */
const LOOK = 12;
/**
 * What two scans say of what lies in one folder.
 * @param now,before `list_children` of it in each
 * @param sides `[{ ask, scan_id }, …]`, this scan and the earlier one
 * @returns `{ rows, was, now, unseen }`: `rows` `{ path, dir, was, now, value, gone }` of what both know; `was`, `now`: the
 *  folder without the rest; `unseen`: the rest, for `unseenSays`
 */
export async function compared(now, before, sides) {
  const lists = [now, before];
  const top = lists.map((l) => closed(l.folder));
  if (top.some(Boolean)) throw unseenError({ why: top.find(Boolean), path: now.folder?.path ?? before.folder?.path, older: !top[0] });
  const states = await Promise.all(sides.map((s) => stateOf(s.ask, s.scan_id)));
  const open = states.findIndex((s) => !s.done);
  if (open >= 0) throw unseenError({ why: "unfinished", path: now.folder?.path ?? before.folder?.path ?? "", older: open === 1 });
  const win = onWindows(now.folder?.path ?? now.items?.[0]?.path ?? "");
  const key = (i) => { const n = now.folder ? (i.name ?? nameOf(i.path)) : i.path; return win ? n.toLowerCase() : n; };
  const has = lists.map((l) => new Map((l.items ?? []).map((i) => [key(i), i])));
  // (where there is more in it than was listed, one that isn't in the list may be small)
  const cut = lists.map((l) => (l.total ?? 0) > (l.items ?? []).length);
  const names = [...new Set(has.flatMap((m) => [...m.keys()]))];
  const size = (i) => i?.size_on_disk ?? 0;
  const missing = names.filter((n) => has.some((m, s) => !m.has(n) && cut[s])).sort((a, b) => Math.max(...has.map((m) => size(m.get(b)))) - Math.max(...has.map((m) => size(m.get(a)))));
  await Promise.all(missing.slice(0, LOOK).map(async (n) => {
    const s = has[0].has(n) ? 1 : 0;
    const i = await sides[s].ask("describe", { path: has[1 - s].get(n).path, top: 1 }).catch((e) => {
      if (!isLost(e)) throw e;
      return null;
    });
    if (i) has[s].set(n, i);
  }));
  const small = new Set(missing.slice(LOOK));
  const [rows, unseen] = [[], []];
  const left = [0, 0];
  for (const n of names) {
    const is = has.map((m) => m.get(n));
    const [a, b] = is.map(size);
    const at = is[0] ?? is[1];
    const why = is.map((i) => i && closed(i));
    if (why.some(Boolean) || small.has(n)) {
      (left[0] += a), (left[1] += b);
      if (a !== b && !small.has(n)) unseen.push({ why: why.find(Boolean), path: at.path, older: !why[0], bytes: Math.max(a, b) });
      continue;
    }
    rows.push({ name: at.name ?? nameOf(at.path), path: at.path, dir: is.every((i) => !i || i.kind === "dir"), was: b, now: a, value: a - b, ...(!is[0] && { gone: true }) });
  }
  const whole = lists.map((l) => (l.folder ? size(l.folder) : (l.items ?? []).reduce((n, i) => n + size(i), 0)));
  return { rows, now: whole[0] - left[0], was: whole[1] - left[1], unseen: unseen.sort((x, y) => y.bytes - x.bytes).map(({ bytes: _, ...x }) => x) };
}
/** With more files than this in it, a folder isn't gone through in both scans only to say this. */
const COMPARED = 1_000_000;
/** Which folders below `path` only one of two scans read: `[{ why, path, older }]`; null: that can't be found out. */
async function apart(sides, path) {
  try {
    const both = await Promise.all(sides.map((s) => s.ask("describe", { path, top: 1 })));
    if (both.some((x) => (x.files ?? 0) > COMPARED)) return null;
    const said = await sides[0].ask("compare_folders", { left_scan_id: sides[0].scan_id, left_path: path, right_scan_id: sides[1].scan_id, right_path: path, moves: "off", limit: 100 });
    if (typeof said?.identical !== "boolean") return null;
    const list = said.not_compared ?? [];
    if (list.length >= 100) return null;
    const sep = onWindows(path) ? "\\" : "/";
    const at = (x) => (x.path === "." ? path : `${path.replace(/[\\/]+$/, "")}${sep}${x.path}`);
    return list.filter((x) => !list.some((y) => y.path === x.path && y.side !== x.side)).map((x) => ({ why: x.why === "not read yet" ? "unfinished" : "denied", path: at(x), older: x.side === "right" }));
  } catch (e) {
    if (e?.name === "AbortError" || e?.gone || e?.spent) throw e;
    return isLost(e) ? [] : null; // (in only one of them: then nothing in it was compared)
  }
}
/**
 * What of a change between two scans may be only that one of them couldn't read a folder: `{ where }`, which; or, where
 * that would take too long to find out, `{ now, was }`, how many each couldn't read; null when nothing is.
 * @param known those that are left out of the change already, and said
 */
export async function unevenly(sides, path = null, known = []) {
  const [now, was] = await Promise.all(sides.map((s) => stateOf(s.ask, s.scan_id)));
  if (!now.unread && !was.unread) return null;
  const which = path && (await apart(sides, path));
  if (!which) return { now: now.unread, was: was.unread };
  const where = which.filter((x) => !known.some((k) => samePath(x.path, k.path) || within(x.path, k.path)));
  return where.length ? { where: where.slice(0, 8) } : null;
}
export function unevenSays(x) {
  if (Array.isArray(x.where)) return t("{what}：变了的，有一部分可能只是没读到。", { what: x.where.filter(isUnseen).slice(0, 4).map(unseenSays).join(t("；")) + (x.where.length > 4 ? t("（还有 {n} 处）", { n: x.where.length - 4 }) : "") });
  if (x.was === x.now) return t("两次扫描各有 {n} 个文件夹没能读，不一定是同样几个：变了的，有一部分可能只是没读到。", { n: x.now });
  return t("没能读的文件夹，以前那次 {was} 个，这次 {now} 个：变了的，有一部分可能只是没读到。", { was: x.was, now: x.now });
}
/** The same for a model. */
export const unevenTold = (x) => (x.where ? `only one of the two scans could read ${x.where.map((y) => `${JSON.stringify(y.path)} (not ${y.older ? "the earlier" : "this"} one)`).join(", ")}` : `each scan couldn't read some folders (${x.was} then, ${x.now} now), maybe not the same`) + ": some of the change may be only that";
/** What of a listing couldn't be read, as `unseen`: it looks empty, and isn't. */
export const unreadIn = (items) => (items ?? []).filter((i) => closed(i) && !i.size_on_disk && i.path).map((i) => ({ why: closed(i), path: i.path }));
/** What is missing from a chart because a scan didn't see it, for the user; "" when nothing is. */
export const missingSays = (list) => (list?.length ? t("{what}：有多大不知道，没有画，也没有算进去。", { what: list.slice(0, 4).map(unseenSays).join(t("；")) + (list.length > 4 ? t("（还有 {n} 处）", { n: list.length - 4 }) : "") }) : "");
