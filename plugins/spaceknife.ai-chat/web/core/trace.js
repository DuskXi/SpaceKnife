// Where what a chart shows comes from, as the map can show it: `{ scan_id, paths?, class_id?, filter? }`
// (docs/plugins.md, section 5.6), what is in `paths`, of that class and fits `filter` (SpaceKnife's own
// syntax); without `paths` anywhere in the scan. Pointing at a row, a cell or a mark lights that up
// (ui/trace.js); and the other way round, which row the item belongs to that is selected on the map.

import { AGES } from "./charts.js";
import { onWindows, samePath, within } from "./paths.js";

const MOST = 100;
const DAY = 86_400;

/** What a row that is no place stands for (design.js, `of`), but for its class, as a filter. Ages count from now, so the
 *  times it was drawn with are reckoned anew. */
export function filterOf(of, now = Date.now() / 1000) {
  const minutes = (at) => Math.max(0, (now - at) / 60);
  return [
    of.query,
    of.min && `>=${of.min}b`,
    of.max && `<${of.max}b`,
    of.after && of.after < now && `m<=${Math.ceil(minutes(of.after))}min`,
    of.before && of.before < now && `m>${Math.ceil(minutes(of.before))}min`,
  ].filter(Boolean).join(";");
}

const traced = (scan_id, paths, of = {}) => {
  const filter = filterOf(of);
  return scan_id && (paths.length || filter || of.class) ? { scan_id, ...(paths.length && { paths: paths.slice(0, MOST) }), ...(of.class && { class_id: of.class }), ...(filter && { filter }) } : null;
};

/** The places a row is made of; a start and an end stand for the whole, an estimate for nothing. */
const placesIn = (r) => (!r || r.stand || r.made !== undefined ? [] : r.members?.length ? r.members.map((m) => m.path) : r.path ? [r.path] : []);

/** What is behind a mark of a design: row `r` of panel `p`, or what is in column `k` of it; without a
 *  row, all of column `k`. Null: nothing the map could show. */
export function traceOf(c, p, r, k = null) {
  if (r?.made !== undefined) return { nowhere: r.est ? "est" : "made" };
  const col = k === null ? null : p.cols?.[k];
  if (k !== null && !col) return null;
  const scan = r?.scan ?? c.scan;
  if (r?.of) return traced(scan, r.of.in ? [r.of.in] : [], r.of);
  const places = r ? placesIn(r) : p.rows.flatMap(placesIn);
  // (folders of the same name in several: the one in this row, or all of them)
  if (col?.below) return traced(scan, places.map((path) => `${path}${/[\\/]$/.test(path) ? "" : onWindows(path) ? "\\" : "/"}${col.below}`));
  return places.length ? traced(scan, places, col ?? {}) : null;
}

/** The same for a chart with a fixed form (charts.js). */
export function traceOfChart(c, r) {
  if (!r) return null;
  const inside = c.path && !c.whole ? [c.path] : [];
  if (c.kind === "types") return traced(c.scan, inside, { class: r.id });
  const now = Date.now() / 1000;
  if (c.kind === "age") return traced(c.scan, inside, { ...(r.id < AGES.length && { after: now - AGES[r.id] * DAY }), ...(r.id > 0 && { before: now - AGES[r.id - 1] * DAY }) });
  return r.path ? traced(c.scan, [r.path]) : null;
}

/** Whether it takes more than one of places, a class and a filter to say what is meant. */
export const several = (x) => !!x && [x.paths, x.class_id, x.filter].filter(Boolean).length > 1;

/**
 * The same as an older program takes it: places, or a class, or a filter, just one of them. Null when it can't
 * be said so: half of it would light up more than was meant.
 * @param at what the map shows now: `{ scan_id, folder }`
 */
export function toHover(what, at) {
  if (!what || what.nowhere) return null;
  if (what.special) return what;
  let { scan_id, paths, class_id, filter } = what;
  if (class_id && filter) (filter = `:class:${class_id};${filter}`), (class_id = undefined);
  if (paths && (class_id || filter)) {
    // (only what is drawn lights up: with the map in that folder, all of it is in there)
    const inside = at?.folder && at.scan_id === scan_id && paths.some((p) => samePath(at.folder, p) || within(at.folder, p));
    if (!inside) return null;
    paths = undefined;
  }
  return { scan_id, ...(paths && { paths }), ...(class_id && { class_id }), ...(filter && { filter }) };
}

/** Which of `rows` the item at `path` belongs to: the one whose place is closest around it, or -1. */
export function rowWith(rows, path) {
  let [best, at] = [-1, -1];
  for (const [i, r] of rows.entries())
    for (const place of placesIn(r)) if (place.length > best && (samePath(path, place) || within(path, place))) [best, at] = [place.length, i];
  return at;
}
