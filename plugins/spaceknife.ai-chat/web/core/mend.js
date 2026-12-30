// Reads a tool call the way it was meant. Models write a number as a text, one thing where a list
// belongs, `folder` for `path`, or a field that isn't there. Where only one reading is possible it is
// taken, and said; what only concerns looks is left out, and said; what could change which data is meant
// is never guessed nor quietly dropped: that is `odd`, and up to whoever runs the call. By the tool's
// schema alone: nothing here knows a model.

import { units } from "./i18n.js";

/** Fields that say how something looks or is called, or why it is asked: without them the same data is
 *  shown. */
const LOOKS = new Set(
  "color colour colors colours palette style styles theme width height size_px legend label labels unit units format caption subtitle description comment comments note reason why explanation purpose index position layout align animate animation interactive tooltip x y axis x_axis y_axis x_label y_label xlabel ylabel show_values show_legend show_labels show_total show_percent show_percentage percent percentage percentages value values text title rows data total numbers series".split(" "),
);

/** What a field is also called, where the schema has the first and the call has none of it. */
const ALSO = {
  path: ["folder", "dir", "directory", "root", "location", "under", "in", "root_path", "folder_path", "file", "file_path"],
  paths: ["folders", "files", "items", "path", "folder_paths", "path_list", "locations"],
  query: ["filter", "pattern", "mask", "search", "q", "glob", "filter_query", "expression"],
  from: ["source", "data_source", "origin", "source_type"],
  mark: ["chart_type", "chart", "type", "kind", "visual", "shape", "marks"],
  kind: ["chart_type", "chart", "type", "mark"],
  scan_id: ["scan", "scanid", "scan_identifier"],
  older_scan_id: ["older", "old_scan_id", "previous_scan_id", "previous", "compare_to", "baseline", "before"],
  name: ["label", "title", "group_name"],
  title: ["heading", "name", "chart_title"],
  limit: ["max", "count", "n", "top", "max_results", "max_items"],
  top: ["limit", "max", "count", "n", "max_rows"],
  columns: ["column", "by"],
  formula: ["bytes", "expression", "calculation", "expr", "value", "amount", "estimate", "size_bytes", "estimated_bytes"],
  why: ["reason", "because", "basis", "assumption"],
  groups: ["group", "grouping", "categories", "group_by"],
  match: ["matches", "patterns", "pattern", "paths", "path", "items", "members"],
  notes: ["annotations", "annotation"],
  at: ["row", "name", "target"],
  text: ["note", "label", "comment"],
  highlight: ["highlights", "emphasis", "emphasize"],
  step: ["interval", "granularity", "period", "bucket"],
  sort: ["order", "order_by", "sort_by"],
  could_go: ["cleanable", "can_go", "removable", "could_be_cleaned", "minus"],
  panels: ["charts", "views", "panel"],
  data: ["sources", "rows", "series"],
};

/** Only for these: they look something up or draw, and change nothing. A tool that isn't here is called by
 *  its exact name with exact arguments, or not at all. */
export const READS = new Set("describe list_children find cleanup_candidates list_scans scan_status list_drives list_snapshots deletion_basket compare_folders chart design_chart calc".split(" "));

/** What is not as the schema has it, in words; nothing is read into it. (null is what isn't given.) */
export function exact(schema, args, at = "") {
  const out = [];
  const look = (v, s, here) => {
    if (s.type === "array") return Array.isArray(v) ? v.forEach((x, i) => look(x, s.items ?? {}, `${here}[${i}]`)) : void out.push(`${here} is a list`);
    if (s.type === "object") return v && typeof v === "object" && !Array.isArray(v) ? void out.push(...exact(s, v, here)) : void out.push(`${here} is an object`);
    if (s.enum && !s.enum.includes(v)) return void out.push(`${here} is one of ${s.enum.join(", ")}`);
    if (s.type === "integer" ? !Number.isInteger(v) : ["string", "number", "boolean"].includes(s.type) && typeof v !== s.type) out.push(`${here} is ${s.type === "integer" ? "a whole number" : `a ${s.type}`}`);
  };
  const known = schema.properties ?? {};
  const name = (k) => (at ? `${at}.${k}` : k);
  for (const [k, v] of Object.entries(args)) {
    if (!Object.hasOwn(known, k)) out.push(`there is no field ${name(k)}`);
    else if (v !== null || schema.required?.includes(k)) look(v, known[k], name(k));
  }
  for (const k of schema.required ?? []) if (args[k] === undefined) out.push(`${name(k)} is missing`);
  return out;
}

const snake = (key) => key.trim().replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[\s-]+/g, "_").toLowerCase();
const object = (v) => !!v && typeof v === "object" && !Array.isArray(v);
export const empty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length) || (object(v) && !Object.keys(v).length);
const show = (v) => (JSON.stringify(v) ?? "").slice(0, 80);

/** A text that holds JSON; as it is when it holds none. */
function unpacked(v) {
  if (typeof v !== "string" || v.length > 200_000 || !/^\s*[[{]/.test(v)) return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** Bytes in a text like `40 GB`; null when it is none. */
export function bytesIn(text) {
  const [, n, unit] = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]i?b?|b|bytes?)?\s*$/i.exec(String(text)) ?? [];
  return n === undefined ? null : Math.round(Number(n) * units.base ** Math.max(0, " kmgt".indexOf(unit && !/^b/i.test(unit) ? unit[0].toLowerCase() : " ")));
}

/** Every value one may choose from in a schema. */
function options(schema, out = new Set()) {
  for (const x of schema?.enum ?? []) out.add(String(x));
  for (const x of Object.values(schema?.properties ?? {})) options(x, out);
  if (schema?.items) options(schema.items, out);
  return out;
}

/**
 * @param schema of the arguments
 * @param args as the model wrote them
 * @param words other words for the values of a field: `{ field: { word: value } }`
 * @returns `{ args, ignored, read, odd }`: `ignored` and `read` in words, for the model; `odd`:
 *   `{ at, key, value }`, fields there are none of that could matter, `at` as `panels.0.data.1`
 */
export function mend(schema, args, words = {}) {
  const [ignored, read, odd] = [[], [], []];
  // (every word for something one can choose: as a flag of its own it says nothing more)
  const flags = new Set([...options(schema), ...Object.values(words).flatMap((x) => Object.keys(x))]);
  const at = (path, key) => [...path, key].join(".");

  function value(v, s, path, key) {
    const here = at(path, key);
    if (s.type === "array") {
      const list = unpacked(v);
      const all = Array.isArray(list) ? list : object(list) && s.items?.type === "object" && !Object.keys(list).some((k) => s.items.properties?.[snake(k)]) ? Object.values(list) : [list];
      if (!Array.isArray(v)) read.push(`${here}: a list`);
      return all.filter((x) => !(x === null || x === "")).map((x, i) => value(x, s.items ?? {}, [...path, key], i));
    }
    if (s.type === "object" || s.properties) {
      const o = unpacked(v);
      return object(o) ? fields(o, s, [...path, key]) : v;
    }
    // one thing, in a list of its own
    if (Array.isArray(v) && v.length === 1) return value(v[0], s, path, key);
    if (s.type === "number" || s.type === "integer") {
      if (typeof v !== "string") return v;
      const n = key === "bytes" ? bytesIn(v) : v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
      if (n === null) return v;
      read.push(`${here}: ${n}`);
      return n;
    }
    if (s.type === "boolean") return typeof v === "string" && /^(true|yes|1)$/i.test(v.trim()) ? true : typeof v === "string" && /^(false|no|0)$/i.test(v.trim()) ? false : v === 1 ? true : v === 0 ? false : v;
    if (typeof v === "number" || typeof v === "boolean") return s.enum && !s.enum.includes(v) ? choice(String(v), s, here, key) : s.type === "string" ? String(v) : v;
    if (s.enum && typeof v === "string") return choice(v, s, here, key);
    return v;
  }

  /** One of the values there are, however it was written; as it is when none is meant for sure. */
  function choice(v, s, here, key) {
    if (s.enum.includes(v)) return v;
    const w = snake(v);
    const known = words[key]?.[w] ?? words[key]?.[w.replace(/s$/, "")];
    const same = known !== undefined ? [known] : s.enum.filter((x) => [w, `${w}s`, w.replace(/s$/, "")].includes(snake(String(x))));
    if (same.length !== 1) return v;
    read.push(`${here} ${show(v)} as ${show(same[0])}`);
    return same[0];
  }

  function fields(o, s, path) {
    const known = s.properties ?? {};
    // (what takes nothing gives the same whatever is said to it)
    if (!path.length && !Object.keys(known).length) return ignored.push(...Object.keys(o)), {};
    const out = {};
    const left = [];
    for (const [k, v] of Object.entries(o)) {
      if (v === null || v === undefined) continue;
      if (known[k]) out[k] = value(v, known[k], path, k);
      else left.push([k, v]);
    }
    for (const [k, v] of left) {
      const w = snake(k);
      const name = known[w] ? w : Object.keys(ALSO).find((to) => known[to] && out[to] === undefined && ALSO[to].includes(w) && fitsKind(v, known[to], words[to]));
      if (name && out[name] === undefined) {
        out[name] = value(v, known[name], path, name);
        read.push(`${at(path, k)} as ${name}`);
      } else if (empty(v)) continue;
      // looks, a flag called like something one can choose, or what stands further out already
      else if (LOOKS.has(w) || (typeof v === "boolean" && flags.has(w)) || (path.length && show(v) === show(args?.[k]))) ignored.push(at(path, k));
      else odd.push({ at: path.join("."), key: k, value: v });
    }
    return out;
  }

  let whole = unpacked(args);
  // the arguments in a box of their own
  for (let i = 0; i < 3 && object(whole); i++) {
    const [[k, v] = [], ...more] = Object.entries(whole);
    if (more.length || schema.properties?.[k] || !object(unpacked(v))) break;
    whole = unpacked(v);
  }
  return { args: object(whole) ? fields(whole, schema, []) : {}, ignored, read, odd };
}

/** An object with its fields called as the schema calls them, where that is clear; the others as they are. */
export function named(o, known, words = {}) {
  const out = Object.fromEntries(Object.entries(o).filter(([k]) => known[k]));
  for (const [k, v] of Object.entries(o)) {
    if (known[k]) continue;
    const w = snake(k);
    const to = known[w] ? w : Object.keys(ALSO).find((x) => known[x] && out[x] === undefined && ALSO[x].includes(w) && fitsKind(v, known[x], words[x]));
    out[to && out[to] === undefined ? to : k] = v;
  }
  return out;
}

/** Whether a value could be what a field takes: `kind: "bars"` is a mark, `kind: "dir"` is none. */
function fitsKind(v, s, words) {
  if (s.enum) return typeof v === "string" && (s.enum.some((x) => snake(String(x)) === snake(v) || snake(String(x)) === `${snake(v)}s`) || words?.[snake(v)] !== undefined);
  if (s.type === "array") return Array.isArray(v) || typeof v === "string" || object(v);
  if (s.type === "string") return typeof v === "string" || typeof v === "number";
  if (s.type === "number" || s.type === "integer") return typeof v === "number" || (typeof v === "string" && bytesIn(v) !== null);
  if (s.type === "boolean") return typeof v === "boolean" || /^(true|false|yes|no)$/i.test(String(v));
  return object(v);
}

/** What was done to a call, as fields of its answer; nothing when it was right as it was. */
export const notesOf = ({ ignored = [], read = [] }) => ({ ...(ignored.length && { ignored: [...new Set(ignored)].slice(0, 12) }), ...(read.length && { read_as: [...new Set(read)].slice(0, 12) }) });
