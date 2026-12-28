// The tools' argument schemas in the plain form every service and small model understands: types,
// descriptions, required fields. What the program's own have beside that (formats, minimums, "or
// null") some services refuse; the program checks the arguments anyway.

import { SHOW } from "./messages.js";

function plain(s) {
  if (!s || typeof s !== "object") return { type: "string" };
  const any = s.anyOf ?? s.oneOf;
  if (any) {
    const first = any.find((x) => x?.type !== "null") ?? {};
    return plain({ ...first, description: s.description ?? first.description });
  }
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  const out = { type: type ?? (s.properties ? "object" : "string") };
  if (s.description) out.description = s.description.replace(/\s+/g, " ").trim();
  if (Array.isArray(s.enum)) out.enum = s.enum.filter((x) => x !== null);
  if (out.type === "array") out.items = plain(s.items);
  if (out.type === "object") {
    out.properties = Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, plain(v)]));
    if (s.required?.length) out.required = s.required;
  }
  return out;
}

/** What a model with little context gets by without: the long explanations of `find`'s second syntax,
 *  and the tools that answer rarer questions. */
const FEW = ["describe", "list_children", "find", "cleanup_candidates", "stage_for_deletion", "deletion_basket", "list_scans", SHOW];
/** What small models use of `show`: with all ten arguments they fill in too much at once. */
const SEEN = ["path", "visual", "highlight"];

/** The program's tools for the model. `small`: its context is short; `simple`: it had better not have
 *  too much to decide; `views`: whether it may change what the user sees. */
export function toolsForModel(tools, { small = false, simple = false, views = true } = {}) {
  return tools
    .filter((t) => (!small || FEW.includes(t.name)) && (views || t.name !== SHOW))
    .map((t) => {
      const input_schema = plain(t.input_schema);
      if (small && t.name === "find" && input_schema.properties.query) {
        delete input_schema.properties.syntax;
        input_schema.properties.query.description = "Conditions separated by `;`: name masks (`*.iso`), `>1gb`, `<10mb`, `m>1y` (changed more than a year ago), `\\temp` (in a folder named temp), `|*.exe` (not). One kind: any of them; different kinds: all.";
      }
      if (simple && t.name === SHOW) input_schema.properties = Object.fromEntries(Object.entries(input_schema.properties).filter(([k]) => SEEN.includes(k)));
      return { name: t.name, description: t.description.replace(/\s+/g, " ").trim(), input_schema };
    });
}
