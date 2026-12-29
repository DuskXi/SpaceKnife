// A scan's number holds only while the program runs. A conversation goes on after it was started again,
// and so do the numbers in it. When there is just one open scan of the same place, that one is meant;
// when there is none, it is said once and not for every call that has the old number.

import { samePath, within } from "./paths.js";

/** Whether the program says that a scan isn't there (any more). */
export const isGone = (e) => e?.code === "UNKNOWN_SCAN" || /\bunknown scan\b/i.test(e?.message ?? "");

/** Where a scan was, from what the conversation knows of it: its roots, else a folder that was in it. */
function placesOf(old, args, messages) {
  const inside = [];
  let roots = null;
  const walk = (x) => {
    if (roots || !x || typeof x !== "object") return;
    if (!Array.isArray(x) && x.scan_id === old && Array.isArray(x.roots) && x.roots.length) return void (roots = x.roots.filter((r) => typeof r === "string"));
    Object.values(x).forEach(walk);
  };
  for (const m of messages) {
    if (m.view?.scan_id === old) inside.push(m.view.folder, m.view.selected);
    if (m.role !== "tool" || !m.text.includes(JSON.stringify(old).slice(1, -1))) continue;
    try {
      walk(JSON.parse(m.text));
    } catch {}
  }
  // (some write the place itself where the number belongs)
  if (/^(?:[A-Za-z]:|~|\/|\\\\)/.test(old)) roots ??= [old];
  for (const p of [args.path, ...[args.paths].flat()]) inside.push(p);
  return { roots, inside: inside.filter((p) => typeof p === "string" && p) };
}

/**
 * What stands for a scan that is gone: `{ now, words }`, `now` the number to use instead, or null.
 * @param open the scans that are open now, as `list_scans` gives them
 */
export function instead(old, args, messages, open) {
  const { roots, inside } = placesOf(old, args, messages);
  const same = (s) => {
    const mine = s.roots ?? [];
    if (roots) return mine.length === roots.length && roots.every((r) => mine.some((x) => samePath(r, x)));
    // (a number nobody ever gave: then the only scan there is)
    if (!inside.length) return open.length === 1;
    return inside.every((p) => mine.some((x) => samePath(p, x) || within(p, x)));
  };
  const fit = open.filter(same);
  // (names of folders and drives are other people's words)
  const where = (s) => (s.roots ?? []).map((r) => JSON.stringify(r)).join(", ");
  if (fit.length === 1) return { now: fit[0].scan_id, words: `scan ${old} is closed; this is from ${fit[0].scan_id}, the open scan of ${where(fit[0])}. Use that scan_id from now on` };
  const list = open.slice(0, 8).map((s) => ({ scan_id: s.scan_id, roots: s.roots }));
  return { now: null, words: `The scan ${old}${roots ? ` of ${roots.map((r) => JSON.stringify(r)).join(", ")}` : ""} is closed: SpaceKnife was started again since, or the user closed it. No call with that scan_id will work.`, open: list };
}
