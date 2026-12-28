// Tool results made short enough for the model's context: whole entries are left out from the end of
// the longest lists, and the result says how many, so the model can ask for the next page. Nothing
// is cut in the middle of a name.

import { guess } from "./tokens.js";

/** What only repeats another field, in every entry of a list. */
const TWICE = new Set(["size_on_disk_text", "total_text", "free_text", "used_text"]);

/** A result without what the model doesn't need: empty fields, and numbers given as text too. */
export function trim(v) {
  if (Array.isArray(v)) return v.map(trim);
  if (!v || typeof v !== "object") return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (x === null || x === "" || (Array.isArray(x) && !x.length && k !== "items" && k !== "candidates")) continue;
    // sizes as text only: models misread long numbers of bytes, and write them wrong
    if (TWICE.has(`${k}_text`) && typeof v[`${k}_text`] === "string") continue;
    if (k === "logical_size" && x === v.size_on_disk) continue;
    out[k] = trim(x);
  }
  return out;
}

/** The longest list in a value, as its holder and key. */
function longest(v, found = { size: 0 }) {
  if (!v || typeof v !== "object") return found;
  for (const [k, x] of Object.entries(v)) {
    if (Array.isArray(x) && x.length > 1) {
      const size = JSON.stringify(x).length;
      if (size > found.size) Object.assign(found, { size, holder: v, key: k });
    }
    if (x && typeof x === "object") longest(x, found);
  }
  return found;
}

/** `value` as JSON of at most `room` tokens; `cut`: how many entries were left out. */
export function fit(value, room, ratio = 1) {
  const cost = (text) => guess(text) * ratio;
  let v = trim(value);
  let text = JSON.stringify(v);
  let cut = 0;
  if (cost(text) <= room) return { text, cut };
  v = structuredClone(v);
  for (let i = 0; i < 40 && cost(text) > room; i++) {
    const l = longest(v);
    if (!l.holder) break;
    const list = l.holder[l.key];
    // what this list may keep if the rest stays as it is
    const share = (room - cost(text) + cost(JSON.stringify(list))) / cost(JSON.stringify(list));
    const keep = Math.max(1, Math.min(list.length - 1, Math.floor(list.length * share)));
    const left = list.length - keep;
    cut += left;
    l.holder[l.key] = list.slice(0, keep);
    if (!Array.isArray(l.holder)) l.holder[`${l.key}_left_out`] = (l.holder[`${l.key}_left_out`] ?? 0) + left;
    text = JSON.stringify(v);
  }
  if (cost(text) > room) {
    // one long text, or no lists at all
    text = JSON.stringify({ incomplete: text.slice(0, Math.max(200, Math.floor(room * 2))) });
    cut++;
  }
  return { text, cut };
}
