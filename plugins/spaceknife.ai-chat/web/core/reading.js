// What a model may say about a chart it designs (`designTool`), and how that is read (`readDesign`).
// Two calls that mean the same are read the same. What can only mean one thing is taken as that; what
// only concerns looks gives way; a row whose data isn't clear is not drawn, and never drawn as if
// nothing were wrong with it (mend.js does the part that holds for every tool).

import { empty, mend, named } from "./mend.js";
import { samePath, within } from "./paths.js";

export const DESIGN = "design_chart";
export const MARKS = ["bars", "pareto", "strip", "stack", "tree", "flame", "polar", "heat", "flow", "before_after", "waterfall", "line", "area", "histogram", "calendar", "scatter", "drive", "drives"];

/** What each source takes: which data is meant, and what it is called. */
export const TAKES = {
  children: ["path"],
  files: ["path"],
  matches: ["path", "query"],
  cleanup: ["path", "name"],
  kinds: ["path"],
  ages: ["path"],
  sizes: ["path", "query"],
  months: ["path", "query", "step"],
  days: ["path", "query", "month"],
  changes: ["path", "older_scan_id"],
  where_changed: ["path", "older_scan_id"],
  total: ["path", "paths", "query", "name", "could_go"],
  calc: ["name", "formula", "why"],
  drives: [],
};
export const FROM = Object.keys(TAKES);
/** These say which data is meant; the others only what it is called or how it counts. */
const WHICH = ["path", "paths", "query", "month", "step", "older_scan_id"];
/** Their rows are no places: they can't be put beside other data. */
export const ALONE = ["kinds", "ages", "sizes", "months", "days", "changes", "where_changed", "drives"];

const text = (description) => ({ type: "string", description });
const texts = (description) => ({ type: "array", items: { type: "string" }, description });
/** What each form is good for: which question it answers, what one sees at once, when there is something to see
 *  in it, and when it misleads. Meaning and rules only, never a sample call: those are copied. */
const FORMS = {
  bars: "how large a few things are beside each other. Lengths on one line compare most exactly, but all they say is which is larger; time wants a form with an axis instead. Amounts that grew and shrank go both ways from a middle line.",
  pareto: "the largest first, each beginning where the one before ended. One sees how few of them make up most of the whole. Says nothing when all are about as large.",
  strip: "one whole cut into parts, for the share at a glance. With more than about six parts they blur.",
  stack: "several wholes one below the other, each cut by `columns`. One sees which is largest and at the same time what each is made of, so it shows two things where bars show one.",
  tree: "one whole cut into many areas. It gives the impression of one giant among crumbs; two that are close can't be told apart.",
  flame: "several levels of folders at once, each above the folder it lies in. One sees whether the space lies at the end of one long branch or is spread, and on which level it splits. The form for how something is built, where the others show one level.",
  polar: "the same levels in rings around a middle, for the balance of a whole with several branches. Outer rings look larger than they are.",
  heat: "a table of colour, rows against `columns`. One sees a pattern across many of them, a gap, one cell that is unlike its neighbours. The size of a whole row is hard to see.",
  flow: "bands from folders or groups to the kinds of files in them. Worth it when several of them lead to the same kind; a tangle when everything leads everywhere.",
  before_after: "two points for each, how large it was and how large it is, joined by a line. One sees what moved, how far and which way, and what stayed.",
  waterfall: "from one amount to another in steps, up and down. For how a total came to change, or for what is left when some of it goes. The first row is where it starts, a last one of `calc` may be where it ends; steps of `calc` have their own sign, and what they leave unexplained is added as a step.",
  line: "how much was changed in each step of time, its ups and downs.",
  area: "the same as a mass; with `running`, how it piled up until now.",
  histogram: "how the space spreads over sizes, ages or time. One sees where the mass lies, and whether there are two heaps instead of one.",
  calendar: "months or days as a grid, a year or a week in each line, the stronger the colour the more was changed. One sees rhythm, pauses and single busy days, which a line smooths over.",
  scatter: "each file or folder a point: the longer ago it was last changed the further left, the larger the higher up; for folders the area of the point is the number of files. One sees how two things go together and what falls out of line: large and long forgotten (upper left), small and crowded. Needs a dozen points or more.",
  drive: "one drive as a whole: what fills it, what could go, what stays free.",
  drives: "every drive of this computer, used and free on one bar, all to one scale. One sees which is tight and where there is room.",
};
const formsOf = (marks) => `How the numbers are shown. Each form makes one kind of statement visible. ${marks.map((k) => `${k}: ${FORMS[k]}`).join(" ")}`;

export const designTool = {
  name: DESIGN,
  description: "Draws charts you design: you say where the numbers come from and in which form to show them, SpaceKnife fills them in. Several panels stand together as one chart, and each can have a form of its own",
  input_schema: {
    type: "object",
    required: ["scan_id", "title", "panels"],
    properties: {
      scan_id: { type: "string" },
      title: text("The point, in the user's language like every name"),
      numbers_only: { type: "boolean", description: "true: nothing is drawn, you only get the numbers, to decide what is worth showing. Without it the user sees the chart at once: there are no drafts" },
      panels: {
        type: "array",
        items: {
          type: "object",
          required: ["mark", "data"],
          properties: {
            mark: { type: "string", enum: MARKS, description: formsOf(MARKS) },
            title: { type: "string" },
            data: {
              type: "array",
              items: {
                type: "object",
                required: ["from"],
                properties: {
                  from: {
                    type: "string",
                    enum: FROM,
                    description:
                      "children, files (the largest), kinds, ages: of `path`. matches: files that fit `query`. sizes: by size of file. months: changed in each `step`. days: on each day of `month`. changes: how much each thing directly in `path` grew or shrank since `older_scan_id`. where_changed: the same followed down to the folders in which it happened, so that growth and loss beside each other both show. cleanup: what SpaceKnife can clean; with a `name` as one row. total: one row called `name`, of a `path`, several `paths` or what fits `query`. calc: one row called `name`, by a `formula` as in `calc`; your own number in it makes it an estimate, say `why`. drives: the drives of this computer, for the form of that name alone",
                  },
                  path: text("The folder this is about; without it the whole scan"),
                  paths: texts("Only for total: several files or folders in one row, each counted once"),
                  query: text("Only for matches, sizes, months, days and total: a filter as for `find`"),
                  name: text("Only for total, cleanup and calc: what the row is called"),
                  formula: text("Only for calc: the formula alone, without a name and an equals sign"),
                  why: text("Only for calc, when it is an estimate: what the estimate rests on"),
                  step: { type: "string", enum: ["month", "quarter", "year"], description: "Only for months: how long one step of time is" },
                  month: text("Only for days: the month, as YYYY-MM"),
                  older_scan_id: text("Only for changes and where_changed: the `scan_id` of the earlier scan or opened snapshot"),
                  could_go: { type: "boolean", description: "Only for total, in a chart of a drive: this is what could be cleaned up" },
                },
              },
            },
            groups: { type: "array", description: "Puts rows together under names you choose", items: { type: "object", required: ["name", "match"], properties: { name: { type: "string" }, match: texts("What belongs to it: paths, or masks for names") } } },
            levels: { type: "integer", description: "Only for flame and polar: how many levels of folders, 2 to 5, below the folder in `data`" },
            color: { type: "string", enum: ["kinds", "ages"], description: "What the colour says, in the colours of the map beside the chat. kinds: which kind of file most of a row is. ages: how long ago it was last changed. It adds a second statement to bars, pareto, strip, tree, scatter, flame and polar; leave it out when it would say nothing" },
            rest_of: text("A folder, or an empty text for the whole scan: what the rows leave of it is shown as well"),
            columns: { type: "string", enum: ["kinds", "ages", "folders"], description: "Only for heat, stack and flow: what each row is cut into. kinds: of file. ages: how long ago changed. folders: the folders inside each, those of one name together" },
            measure: { type: "string", enum: ["size", "files"] },
            sort: { type: "string", enum: ["largest", "name", "oldest", "newest", "as_given"] },
            top: { type: "integer", description: "At most so many rows; the others are put together" },
            running: { type: "boolean", description: "Only for line and area: each point adds up all before it" },
            highlight: texts("Names of the rows that are to stand out"),
            notes: { type: "array", items: { type: "object", required: ["at", "text"], properties: { at: text("Name of a row"), text: { type: "string" } } } },
          },
        },
      },
    },
  },
};
/** The same without the drive, for when the plugin may not ask about drives. */
const DISKS = ["drive", "drives"];
export const designOnly = JSON.parse(JSON.stringify(designTool), (k, v) => (k === "enum" ? v.filter((x) => !DISKS.includes(x)) : k === "could_go" ? undefined : v === formsOf(MARKS) ? formsOf(MARKS.filter((x) => !DISKS.includes(x))) : typeof v === "string" ? v.replace(/ drives: the drives of this computer.*$/, "") : v));

/** Other words for the same. */
const WORDS = {
  mark: {
    bar: "bars", bar_chart: "bars", horizontal_bar: "bars", column: "bars", column_chart: "bars", ranking: "bars", list: "bars", table: "bars",
    pie: "strip", pie_chart: "strip", donut: "strip", doughnut: "strip", stacked_bar: "strip", stacked_bars: "strip", stacked: "strip", share: "strip", proportion: "strip",
    treemap: "tree", tree_map: "tree", mosaic: "tree", line_chart: "line", trend: "line", area_chart: "area", distribution: "histogram", hist: "histogram", timeline: "histogram",
    calendar_heatmap: "calendar", scatter_plot: "scatter", scatterplot: "scatter", points: "scatter", bubble: "scatter", heatmap: "heat", heat_map: "heat", matrix: "heat", sankey: "flow", alluvial: "flow",
    cascade: "waterfall", bridge: "waterfall", cumulative: "pareto", flame_graph: "flame", flamegraph: "flame", icicle: "flame", partition: "flame", radial: "polar", polar_flame: "polar",
    dumbbell: "before_after", slope: "before_after", slope_chart: "before_after", slopegraph: "before_after", arrows: "before_after", diverging: "bars", diverging_bars: "bars", all_drives: "drives", disks: "drives", volumes: "drives", stack_bar: "stack", capacity: "drive", disk: "drive", volume: "drive", gauge: "drive", usage: "drive",
  },
  from: {
    folder: "children", folders: "children", subfolders: "children", child: "children", items: "children", directory: "children", directories: "children", list_children: "children",
    file: "files", largest_files: "files", top_files: "files", find: "matches", search: "matches", match: "matches", query: "matches", filter: "matches",
    cleanup_candidates: "cleanup", cleanable: "cleanup", clean: "cleanup", clean_up: "cleanup", type: "kinds", types: "kinds", classes: "kinds", class: "kinds", categories: "kinds", kind: "kinds", file_types: "kinds",
    age: "ages", by_age: "ages", size: "sizes", by_size: "sizes", month: "months", monthly: "months", by_month: "months", day: "days", daily: "days", by_day: "days",
    change: "changes", diff: "changes", difference: "changes", compare: "changes", deep_changes: "where_changed", changed: "where_changed", growth: "where_changed", sum: "total", totals: "total", path: "total", paths: "total", guess: "calc", estimate: "calc", estimated: "calc", formula: "calc", computed: "calc", calculation: "calc", calculated: "calc", list_drives: "drives", disks: "drives", all_drives: "drives",
  },
  step: { monthly: "month", months: "month", quarterly: "quarter", quarters: "quarter", yearly: "year", annually: "year", annual: "year", years: "year" },
  columns: { type: "kinds", types: "kinds", class: "kinds", classes: "kinds", kind: "kinds", age: "ages", folder: "folders", subfolders: "folders", names: "folders" },
  measure: { bytes: "size", size_on_disk: "size", space: "size", gb: "size", count: "files", file_count: "files", number: "files", number_of_files: "files" },
  color: { kind: "kinds", type: "kinds", types: "kinds", class: "kinds", category: "kinds", age: "ages", time: "ages", date: "ages", modified: "ages" },
  sort: { size: "largest", desc: "largest", descending: "largest", largest_first: "largest", biggest: "largest", alphabetical: "name", time: "oldest", none: "as_given" },
};

const list = (v) => (Array.isArray(v) ? v : empty(v) ? [] : [v]);
const PANEL = designTool.input_schema.properties.panels.items.properties;
const ROW = PANEL.data.items.properties;
/** What is left of a drive or a whole has a name, but is no data: the program works it out. */
const LEFT_OVER = /其余|其他|剩|空闲|可用|已用|空着|\b(?:free|others?|rest|remain\w*|left|used|available|unused)\b/i;

/** On a total with a name and nothing that says of what: it is of the whole scan only if the name means
 *  that, which takes a look at the scan (design.js, `callsIt`). */
export const LOOSE = Symbol("loose");

/** Panels as they were meant when the call has only one, not in a list, or says the source beside the
 *  mark instead of in `data`. */
function lifted(args) {
  const unpack = (v) => {
    if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return v;
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  };
  const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  let all = unpack(args);
  for (let i = 0; i < 3 && isObject(all) && Object.keys(all).length === 1 && !("panels" in all) && isObject(unpack(Object.values(all)[0])); i++) all = unpack(Object.values(all)[0]);
  if (!isObject(all)) return {};
  all = named(all, designTool.input_schema.properties, WORDS);
  if (empty(all.panels) && ["mark", "data", "from", "chart_type"].some((k) => k in all)) {
    const { scan_id, title, panels: _, ...panel } = all;
    all = { ...(scan_id !== undefined && { scan_id }), ...(title !== undefined && { title }), panels: [panel] };
  }
  const panels = unpack(all.panels);
  const several = Array.isArray(panels) ? panels : isObject(panels) && !["mark", "data", "from"].some((k) => k in panels) ? Object.values(panels) : empty(panels) ? [] : [panels];
  // a field of a panel, one step too far out: with one panel it is clear whose it is
  if (several.length === 1 && isObject(unpack(several[0]))) {
    const { scan_id, title, panels: _, ...stray } = all;
    const mine = named(stray, { ...PANEL, ...Object.fromEntries(["from", ...WHICH, "formula"].map((k) => [k, ROW[k]])) }, WORDS);
    const out = Object.fromEntries(Object.entries(mine).filter(([k]) => PANEL[k] || ROW[k]));
    if (Object.keys(out).length) {
      several[0] = { ...out, ...named(unpack(several[0]), PANEL, WORDS) };
      all = { ...(scan_id !== undefined && { scan_id }), ...(title !== undefined && { title }), ...Object.fromEntries(Object.entries(mine).filter(([k]) => !(k in out))) };
    }
  }
  return {
    ...all,
    panels: several.map(unpack).filter(isObject).map((x) => {
      const p = named(x, { ...PANEL, ...Object.fromEntries(["from", ...WHICH, "formula"].map((k) => [k, ROW[k]])) }, WORDS);
      const mine = ["from", ...WHICH, "formula"].filter((k) => k in p && !empty(p[k]));
      if (!mine.length) return p;
      const rest = Object.fromEntries(Object.entries(p).filter(([k]) => !mine.includes(k)));
      const beside = Object.fromEntries(mine.map((k) => [k, p[k]]));
      const rows = list(unpack(p.data)).map(unpack);
      // (a field the rows have themselves says it better; a guess, or a row that doesn't say its source,
      // is of no folder)
      const takes = (r) => isObject(r) && ("from" in r || "from" in beside) && !/^estim|^guess/i.test(String(r.from)) && !("paths" in r);
      return { ...rest, data: rows.length ? rows.map((r) => (takes(r) ? { ...beside, ...r } : r)) : [beside] };
    }),
  };
}

/**
 * One row of data, as it is meant.
 * @returns `{ d }`, or `{ rest: true }`: what the program works out itself, or `{ error }`
 */
export function meant(row, { mark, many }, said) {
  const d = Object.fromEntries(Object.entries(row).filter(([, v]) => !empty(v)));
  const has = (k) => d[k] !== undefined;
  const wholes = ["drive", "waterfall"].includes(mark);
  const read = (what) => said.read.push(what);
  const drop = (k) => (delete d[k], said.ignored.push(`${k} of ${d.from}`));
  if (!FROM.includes(d.from)) {
    if (has("from")) return { error: `from ${JSON.stringify(d.from)}: use ${FROM.join(", ")}` };
    const from = has("older_scan_id") ? "changes" : has("month") ? "days" : has("step") ? "months" : has("paths") ? "total"
      : has("query") ? (has("name") || wholes ? "total" : "matches")
      : has("path") && (has("name") || wholes) ? "total"
      : has("formula") && has("name") ? "calc" : null;
    if (!from && !has("path") && (LEFT_OVER.test(d.name ?? "") || (wholes && !has("name")))) return { rest: true };
    if (!from) return { error: `a row${has("name") ? ` called ${JSON.stringify(d.name)}` : ""} doesn't say where it is from` };
    d.from = from;
    read(`a row without from as ${from}`);
  }
  // one path in the list for several
  if (has("paths") && d.from !== "total") {
    if (d.paths.length === 1 && !has("path")) (d.path = d.paths[0]), delete d.paths, read("paths as path");
    else if (d.from === "children" && has("name")) (d.from = "total"), read("children of several paths as total");
  }
  if (["children", "files"].includes(d.from) && has("query")) read(`${d.from} with a query as ${has("name") ? "total" : "matches"}`), (d.from = has("name") ? "total" : "matches");
  else if (d.from === "children" && has("older_scan_id")) (d.from = "changes"), read("children with older_scan_id as changes");
  // a name for what would be many rows: one row of that name
  else if (d.from === "matches" && has("name") && has("query")) read("matches with a name as total"), (d.from = "total");
  else if (d.from === "children" && has("name") && many && has("path")) read("children with a name as total"), (d.from = "total");
  // (a guess is what it says it is, wherever it is of)
  if (d.from === "calc") for (const k of WHICH) if (has(k)) drop(k);
  if (d.from === "months" && d.step === "day") (d.from = "days"), delete d.step, read("months by day as days");
  if (d.from === "days" && d.step === "day") delete d.step;
  if (d.from === "months" && mark === "calendar" && has("step") && d.step !== "month") drop("step");
  if (d.from === "total" && has("paths") && has("path")) {
    // (the folder around them says nothing more; two different things would be a guess)
    if (d.paths.every((x) => samePath(x, d.path) || within(x, d.path))) drop("path");
    else return { error: "total takes path or paths, not both" };
  }
  for (const k of Object.keys(d)) {
    if (k === "from" || TAKES[d.from].includes(k)) continue;
    if (WHICH.includes(k)) return { error: `${d.from} takes no ${k}`, without: Object.fromEntries(Object.entries(d).filter(([x]) => x !== k)) };
    drop(k);
  }
  const missing = { matches: "query", changes: "older_scan_id", where_changed: "older_scan_id", calc: "formula" }[d.from];
  if (missing && !has(missing)) return { error: `${d.from} needs ${missing}${d.from === "calc" ? ": size(…) of what it is made of, or your own estimate with its unit (3 GB), and why" : ""}` };
  if (d.from === "calc" && !has("name")) return { error: "calc needs a name" };
  if (d.from === "total" && (d.paths?.length ?? 0) > 1 && !has("name")) return { error: "a total of several paths needs a name" };
  if (d.from === "total" && has("name") && !has("path") && !has("paths") && !has("query")) d[LOOSE] = true;
  return { d };
}

/** Whether a panel is nothing but one bar. */
const lone = (p) => p.mark === "bars" && p.data.length === 1 && p.data[0].from === "total" && !p.wrong.length && !p.rest && !list(p.groups).length && p.rest_of === undefined && p.measure !== "files";

/** Why a text that looks like JSON isn't any: `null` when it is, or doesn't look like it. */
function broken(v) {
  if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return null;
  try {
    return JSON.parse(v), null;
  } catch {
    // (up to the first bracket that closes nothing, or is left open)
    const open = [];
    let quoted = false;
    for (let i = 0; i < v.length; i++) {
      if (quoted) v[i] === "\\" ? i++ : v[i] === '"' && (quoted = false);
      else if (v[i] === '"') quoted = true;
      else if ("[{".includes(v[i])) open.push(v[i]);
      else if ("]}".includes(v[i]) && open.pop() !== (v[i] === "]" ? "[" : "{")) return `a ${v[i]} too many after ${JSON.stringify(v.slice(Math.max(0, i - 40), i))}`;
      else if (v[i] === ":" && open.at(-1) === "[") return `a field in a list, without { } around it, after ${JSON.stringify(v.slice(Math.max(0, i - 40), i))}`;
    }
    return open.length ? `${open.length} brackets are not closed` : "it can't be read";
  }
}

/**
 * The whole call: `{ scan_id, title, panels, ignored, read, wrong }`. Each panel: its fields, `data` with
 * the rows that are clear, `skipped`: `{ name, why }` of those that aren't, `rest`: whether it named what
 * the program works out, `wrong`: why it can't be drawn at all, `clear`: the panel as it would be written
 * right.
 */
export function readDesign(args) {
  const m = mend(designTool.input_schema, lifted(args), WORDS);
  const said = { ignored: m.ignored, read: m.read };
  const oddAt = (at) => m.odd.filter((x) => x.at === at);
  // (of which of several panels a field further out is can't be told: they are drawn without it, and that is said)
  const outside = (x) => named({ [x.key]: x.value }, PANEL, WORDS);
  const stray = oddAt("").filter((x) => Object.keys(outside(x)).some((k) => PANEL[k]));
  const wrong = oddAt("").filter((x) => !stray.includes(x)).map((x) => `there is no field ${x.key}`);
  const bad = broken(args?.panels);
  if (bad) wrong.push(`panels is a text that is no valid JSON (${bad}); write the list itself`);
  let panels = list(bad ? [] : m.args.panels).map((p, i) => {
    let { mark } = p;
    const out = { ...p, skipped: [], wrong: oddAt(`panels.${i}`).map((x) => `a panel has no field ${x.key}`), rest: false };
    for (const x of m.odd) if (x.at.startsWith(`panels.${i}.`) && !/\.data\.\d+$/.test(x.at)) out.wrong.push(`${x.at.split(".").slice(2).join(".")} has no field ${x.key}`);
    // (how it looks changes no number)
    if (!MARKS.includes(mark)) said.read.push(`mark ${JSON.stringify(mark ?? "")} as bars`), (mark = "bars");
    for (const [k, all] of [["measure", ["size", "files"]], ["columns", ["kinds", "ages", "folders"]]]) if (p[k] !== undefined && !all.includes(p[k])) out.wrong.push(`${k} ${JSON.stringify(p[k])}: use ${all.join(" or ")}`);
    // (how it looks changes no number)
    if (p.color !== undefined && !["kinds", "ages"].includes(p.color)) delete out.color, delete p.color, said.ignored.push(`color ${JSON.stringify(p.color)}: a colour says kinds or ages`);
    const rows = mark === "drives" ? [{ from: "drives" }] : list(p.data);
    const data = [];
    const clear = [];
    for (const [j, row] of rows.entries()) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        out.skipped.push({ name: String(row).slice(0, 60), why: "a row is an object with from" });
        continue;
      }
      const odd = oddAt(`panels.${i}.data.${j}`);
      const r = odd.length ? { error: `${row.from ?? "a row"} takes no ${odd.map((x) => x.key).join(", ")}` } : meant(row, { mark, many: rows.length > 1 }, said);
      if (r.rest) {
        out.rest = true;
        said.ignored.push(`${JSON.stringify(row.name ?? "")}: SpaceKnife works that out itself`);
      } else if (r.error) {
        out.skipped.push({ name: row.name ?? row.path ?? "", why: r.error });
        if (r.without) clear.push(r.without);
      } else data.push(r.d), clear.push(r.d);
    }
    if (rows.length > 12) out.wrong.push("at most 12 sources in a panel");
    // looks give way to what is shown
    // (what is worked out is no part of the disk: it stands in bars, with others in a panel of its own)
    const beside = data.filter((d) => d.from === "calc").length;
    // (one of them among others is compared with them, instead of standing alone)
    const together = beside === 1 && data.every((d) => ["total", "calc"].includes(d.from)) && !list(p.groups).length && p.rest_of === undefined;
    if (beside && !["bars", "waterfall"].includes(mark) && (beside === data.length || mark === "drive" || together)) (mark = "bars"), said.read.push(`${p.mark} with calc as bars`);
    // (one whole, or several each cut into its columns: both are called stacked)
    if (mark === "strip" && p.columns !== undefined) (mark = "stack"), said.read.push("strip with columns as stack");
    if (mark === "flow" && p.columns === "ages") (mark = "stack"), said.read.push("flow by ages as stack");
    // (what is taken away needs something to be taken from: the whole)
    if (mark === "waterfall" && data.length && !["total", "changes", "where_changed", "calc"].includes(data[0].from)) data.unshift({ from: "total" }), clear.unshift({ from: "total" }), said.read.push("the waterfall starts with the whole scan");
    // (a drive shows what is left anyway)
    if (mark === "drive" && p.rest_of !== undefined) (delete out.rest_of), (delete p.rest_of), said.ignored.push("rest_of: a drive shows what else is in it by itself");
    if (p.rest_of !== undefined && data.some((d) => !["total", "calc"].includes(d.from))) (delete out.rest_of), said.ignored.push("rest_of: only totals leave a rest");
    return { ...out, mark, data, clear: { ...Object.fromEntries(Object.entries(p).filter(([k]) => k !== "data" && PANEL[k])), mark, data: clear } };
  });
  panels = panels.flatMap((p) => {
    const beside = p.data.filter((d) => d.from === "calc");
    if (!beside.length || beside.length === p.data.length || p.mark === "waterfall" || (p.mark === "bars" && !list(p.groups).length && p.rest_of === undefined)) return [p];
    said.read.push("calc in bars of its own");
    const rest = p.data.filter((d) => d.from !== "calc");
    return [{ ...p, data: rest, clear: { ...p.clear, data: rest } }, { mark: "bars", data: beside, skipped: [], wrong: [], rest: false, clear: { mark: "bars", data: beside } }];
  });
  // several of one bar each are one of several
  if (panels.length > 1 && panels.filter(lone).length > 1) {
    const [first, ...more] = panels.filter(lone);
    const named_ = (p) => ({ ...p.data[0], ...(!p.data[0].name && p.title && { name: p.title }) });
    first.data = [first, ...more].map(named_);
    first.clear = { ...first.clear, data: first.data };
    first.skipped = [first, ...more].flatMap((p) => p.skipped);
    delete first.title;
    delete first.clear.title;
    panels = panels.filter((p) => !more.includes(p));
    said.read.push("panels of one bar each as one panel");
  }
  // what can't stand together stands side by side
  panels = panels.flatMap((p) => {
    const alone = p.data.filter((d) => ALONE.includes(d.from));
    if (!alone.length || p.data.length < 2 || p.wrong.length) return [p];
    // (what changed in several folders since the same scan can stand together)
    if (p.data.every((d) => ["changes", "where_changed"].includes(d.from) && d.older_scan_id === p.data[0].older_scan_id)) return [p];
    const others = p.data.filter((d) => !ALONE.includes(d.from));
    const parts = [...(others.length ? [others] : []), ...alone.map((d) => [d])];
    if (panels.length - 1 + parts.length > 4) return [{ ...p, wrong: [`${alone[0].from} can't be put together with other data: use a panel for each`] }];
    said.read.push(`${parts.length} panels, one for each source`);
    return parts.map((data, i) => ({ ...p, title: i ? undefined : p.title, data, skipped: i ? [] : p.skipped, clear: { ...p.clear, data, ...(i && { title: undefined }) } }));
  });
  return { scan_id: m.args.scan_id, title: m.args.title ?? "", panels, wrong, unused: stray.map((x) => `${x.key} belongs into a panel: with several it isn't clear into which, so it was not used`), ...said };
}

/** The schema of the same call for services that write by one (`format`, `response_format`): each source
 *  with its own fields only, and every field there, so that nothing can be written that isn't read. In
 *  the subset that all of them take: all fields required, null for none, no others. */
export function strictSchema(scan_id, only = designTool) {
  const shape = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
  const maybe = (type) => ({ type: [type, "null"] });
  const choice = (values) => ({ anyOf: [{ type: "string", enum: values }, { type: "null" }] });
  const field = { path: maybe("string"), query: maybe("string"), name: maybe("string"), step: choice(["month", "quarter", "year"]), month: maybe("string"), older_scan_id: { type: "string" }, could_go: maybe("boolean"), paths: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }] }, bytes: { type: "number" } };
  const rows = Object.entries(TAKES).map(([from, takes]) => shape({ from: { type: "string", enum: [from] }, ...Object.fromEntries(takes.map((k) => [k, (from === "matches" && k === "query") || (from === "estimate" && k === "name") ? { type: "string" } : field[k]])) }));
  return shape({
    scan_id: { type: "string", enum: [scan_id] },
    title: { type: "string" },
    panels: {
      type: "array",
      items: shape({
        mark: { type: "string", enum: only.input_schema.properties.panels.items.properties.mark.enum },
        title: maybe("string"),
        data: { type: "array", items: { anyOf: rows } },
        groups: { anyOf: [{ type: "array", items: shape({ name: { type: "string" }, match: { type: "array", items: { type: "string" } } }) }, { type: "null" }] },
        rest_of: maybe("string"),
        columns: choice(["kinds", "ages", "folders"]),
        color: choice(["kinds", "ages"]),
        levels: maybe("integer"),
        measure: choice(["size", "files"]),
      }),
    },
  });
}
