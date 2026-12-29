// What a model would otherwise reckon in its head, given with the answer of the tool: what part of the
// folder and of the scan a thing is, how long it hasn't changed, how large its files are on average, what
// the listed ones come to and what isn't listed. For small models this is what helps most; it takes no
// words in the instructions.

import { percent } from "./charts.js";
import { size } from "./i18n.js";

const DAY = 86_400_000;
const has = (x) => Number.isFinite(x) && x > 0;

/** One entry: with its part of `all`, and its date with how long ago that is. */
function entry(x, all, now) {
  if (!x || typeof x !== "object") return x;
  const at = Date.parse(x.modified ?? "");
  return {
    ...x,
    ...(has(all) && has(x.size_on_disk) && { part: percent(x.size_on_disk, all) }),
    ...(Number.isFinite(at) && { modified: `${String(x.modified).slice(0, 10)}, ${Math.max(0, Math.floor((now - at) / DAY))} days ago` }),
  };
}

/** The lists there are in the answers, and what they are a part of. */
const LISTS = { items: "folder", results: "found", candidates: "found", largest_items: "self", largest_files: "self", by_class: "self" };

/**
 * An answer of a tool with those numbers.
 * @param whole bytes in the whole scan, 0 when that isn't known
 */
export function derived(said, { whole = 0, now = Date.now() } = {}) {
  if (!said || typeof said !== "object" || Array.isArray(said)) return said;
  const sizes = { folder: said.folder?.size_on_disk, found: said.matching_size_on_disk ?? said.size_on_disk, self: said.size_on_disk };
  const out = entry(said, 0, now);
  for (const [k, of] of Object.entries(LISTS)) if (Array.isArray(said[k])) out[k] = said[k].map((x) => entry(x, sizes[of], now));
  const own = sizes.folder ?? sizes.found;
  if (said.folder && typeof said.folder === "object") out.folder = entry(said.folder, 0, now);
  if (has(own) && has(whole) && own < whole) out.part_of_scan = percent(own, whole);
  const files = said.folder?.files ?? said.matching_files ?? said.files;
  if (has(own) && files > 1) out.average_file = size(own / files);
  return out;
}

/** What the entries that are handed on come to, and those that aren't: `text` as fit.js made it. */
export function summed(said, text) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    return {};
  }
  const [k, all, count] = Array.isArray(said?.items) ? ["items", said.folder?.size_on_disk, said.total] : Array.isArray(said?.results) ? ["results", said.matching_size_on_disk, said.matching_files] : Array.isArray(said?.candidates) ? ["candidates", said.size_on_disk, said.count] : [];
  const shown = v[k]?.length;
  if (!(shown > 1)) return {};
  const sum = said[k].slice(0, shown).reduce((n, x) => n + (x.size_on_disk ?? 0), 0);
  // (a folder all of whose files fit a filter is one entry: how many are left can't be told then)
  const over = k === "results" ? (said.more ?? count > said[k].length) || shown < said[k].length : (count ?? said[k].length) > shown;
  const left = k === "results" ? "" : `${(count ?? said[k].length) - shown}, `;
  // (candidates may lie inside each other: their sum would count that twice)
  if (k === "candidates" || !has(sum)) return {};
  return { listed: `${shown}, together ${size(sum)}${has(all) ? ` (${percent(sum, all)})` : ""}`, ...(over && has(all) && all > sum && { not_listed: `${left}together ${size(all - sum)}` }) };
}
