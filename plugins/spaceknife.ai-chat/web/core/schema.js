// The tools' argument schemas in the plain form every service and small model understands: types,
// descriptions, required fields. What the program's own have beside that (formats, minimums, "or
// null") some services refuse; the program checks the arguments anyway.

import { SHOW } from "./messages.js";

function plain(s, defs = s?.$defs ?? {}, depth = 0) {
  if (!s || typeof s !== "object" || depth > 20) return { type: "string" };
  // (the values one may choose from are often kept apart, and only named here)
  if (typeof s.$ref === "string") {
    const { $ref, ...own } = s;
    return plain({ ...defs[$ref.split("/").at(-1)], ...own }, defs, depth + 1);
  }
  const any = s.anyOf ?? s.oneOf;
  if (any) {
    const some = any.filter((x) => x?.type !== "null");
    const first = some[0] ?? {};
    // one value each: a list of them
    const all = some.length > 1 && some.every((x) => x?.const !== undefined) ? { type: "string", enum: some.map((x) => x.const) } : first;
    return plain({ ...all, ...(s.description && { description: s.description }) }, defs, depth + 1);
  }
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  const out = { type: type ?? (s.properties ? "object" : "string") };
  if (s.description) out.description = s.description.replace(/\s+/g, " ").trim();
  if (Array.isArray(s.enum)) out.enum = s.enum.filter((x) => x !== null);
  if (out.type === "array") out.items = plain(s.items, defs, depth + 1);
  if (out.type === "object") {
    out.properties = Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, plain(v, defs, depth + 1)]));
    if (s.required?.length) out.required = s.required;
  }
  return out;
}

/** What a model with little context gets by without: the long explanations of `find`'s second syntax,
 *  and the tools that answer rarer questions. */
const FEW = ["describe", "list_children", "find", "cleanup_candidates", "stage_for_deletion", "deletion_basket", "list_scans", SHOW];
/** With these a large model with little context can still scan what it is asked to look at. */
const SCANS = ["scan", "scan_status"];
/** For programs, not for models: a page of fields with sets that refer to each other. The plugin asks it itself where it
 *  would go through many folders (survey.js). */
const NOT = ["survey"];
/** What small models use of `show`: with all ten arguments they fill in too much at once. */
const SEEN = ["path", "visual", "highlight"];

/** The program's tools for the model. `small`: its context is short, `scans`: but it may scan; `simple`: it had better not have
 *  too much to decide; `views`: whether it may change what the user sees. */
export function toolsForModel(tools, { small = false, scans = false, simple = false, views = true } = {}) {
  return tools
    .filter((t) => !NOT.includes(t.name) && (!small || FEW.includes(t.name) || (scans && SCANS.includes(t.name))) && (views || t.name !== SHOW))
    .map((t) => {
      const input_schema = plain(t.input_schema);
      if (small && t.name === "find" && input_schema.properties.query) {
        delete input_schema.properties.syntax;
        input_schema.properties.query.description = "Conditions, separated by `;`. A mask for the name of a file: `*` stands for any letters, `?` for one. `>` or `<` and a size: a number with kb, mb, gb or tb right after it. `m>` or `m<` and an age, a number with h, d, w, month or y: changed longer ago than that, or since. `\\` before a mask: inside a folder of that name. `|` before a condition: not. Of several of one kind, one has to fit; different kinds all have to.";
      }
      if (simple && t.name === SHOW) input_schema.properties = Object.fromEntries(Object.entries(input_schema.properties).filter(([k]) => SEEN.includes(k)));
      return { name: t.name, description: t.description.replace(/\s+/g, " ").trim(), input_schema };
    });
}
