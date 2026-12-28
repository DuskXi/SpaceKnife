// Where what a chart shows comes from, as the map can show it: `{ scan_id, paths?, filter? }`, what is in
// `paths` and fits `filter` (SpaceKnife's own syntax). Pointing at a row, a cell or a mark lights that up
// (ui/trace.js); and the other way round, which row the item belongs to that is selected on the map.

import { AGES } from "./charts.js";
import { samePath, within } from "./paths.js";

const MOST = 100;
const DAY = 86_400;

/** What a row that is no place stands for (design.js, `of`) as a filter. Ages count from now, so the
 *  times it was drawn with are reckoned anew. */
export function filterOf(of, now = Date.now() / 1000) {
  const minutes = (at) => Math.max(0, (now - at) / 60);
  return [
    of.query,
    of.class && `:class:${of.class}`,
    of.min && `>=${of.min}b`,
    of.max && `<${of.max}b`,
    of.after && of.after < now && `m<=${Math.ceil(minutes(of.after))}min`,
    of.before && of.before < now && `m>${Math.floor(minutes(of.before))}min`,
  ].filter(Boolean).join(";");
}

const traced = (scan_id, paths, filter) => (scan_id && (paths.length || filter) ? { scan_id, ...(paths.length && { paths: paths.slice(0, MOST) }), ...(filter && { filter }) } : null);

/** The places a row is made of; a start and an end stand for the whole, an estimate for nothing. */
const placesIn = (r) => (!r || r.stand || r.est ? [] : r.members?.length ? r.members.map((m) => m.path) : r.path ? [r.path] : []);

/** What is behind a mark of a design: row `r` of panel `p`, or what is in column `k` of it; without a
 *  row, all of column `k`. Null: nothing the map could show. */
export function traceOf(c, p, r, k = null) {
  const col = k === null ? null : p.cols?.[k];
  if (k !== null && !col) return null;
  const scan = r?.scan ?? c.scan;
  if (r?.of) return traced(scan, r.of.in ? [r.of.in] : [], filterOf(r.of));
  const places = r ? placesIn(r) : p.rows.flatMap(placesIn);
  return places.length ? traced(scan, places, col ? filterOf(col) : "") : null;
}

/** The same for a chart with a fixed form (charts.js). */
export function traceOfChart(c, r) {
  if (!r) return null;
  const inside = c.path ? [c.path] : [];
  if (c.kind === "types") return traced(c.scan, inside, filterOf({ class: r.id }));
  const now = Date.now() / 1000;
  if (c.kind === "age") return traced(c.scan, inside, filterOf({ ...(r.id < AGES.length && { after: now - AGES[r.id] * DAY }), ...(r.id > 0 && { before: now - AGES[r.id - 1] * DAY }) }, now));
  return r.path ? traced(c.scan, [r.path], "") : null;
}

/** Which of `rows` the item at `path` belongs to: the one whose place is closest around it, or -1. */
export function rowWith(rows, path) {
  let [best, at] = [-1, -1];
  for (const [i, r] of rows.entries())
    for (const place of placesIn(r)) if (place.length > best && (samePath(path, place) || within(path, place))) [best, at] = [place.length, i];
  return at;
}
