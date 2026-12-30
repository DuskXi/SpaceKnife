// Draws a chart that a model designed (core/design.js). How it looks is decided here, whatever was
// asked for: one hue from strong to pale, the program's colours for kinds of files, stripes for what
// the model only estimates. Every number also stands in rows of text, which are the chart's table.

import { amount, cutOf, freed, fromOf, linesOfPanel, freedWords, madeBy, nameOfPanel, scalesOf, SHORT, short as shortOf, sound, telling, trueOf } from "../core/design.js";
import { partly } from "../core/doubt.js";
import { CLASS_NAMES, percent } from "../core/charts.js";
import { count, isEnglish, size, t, units } from "../core/i18n.js";
import { nameOf } from "../core/paths.js";
import { rowWith, traceOf } from "../core/trace.js";
import { linkUp, ofSpan, tint, rowsOf } from "./chart.js";
import { flameOf, polarOf } from "./levels.js";
import { h, icon, pathLink, visible } from "./dom.js";
import { numberSign, opinion, sign } from "./markdown.js";
import { traced } from "./trace.js";

const SVG = "http://www.w3.org/2000/svg";
const draw = (tag, props) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(props)) e.setAttribute(k, v);
  return e;
};
const pct = (n) => `${(100 * n).toFixed(3)}%`;
const tip = (name, ...more) => [visible(name), ...more].filter(Boolean).join("  ");

/** Round values for lines across a plot, at most four, up to at least `most`. */
export function ticks(most, plain) {
  let unit = 1;
  if (!plain) while (most / unit >= units.base && unit < units.base ** 4) unit *= units.base;
  const m = most / unit;
  let step = 10 ** Math.floor(Math.log10(m || 1));
  for (const k of [1, 2, 5, 10]) if (m / (step * k) <= 3.0001) { step *= k; break; }
  const out = [];
  for (let i = 1; i * step < m + step * 0.999; i++) out.push(i * step * unit);
  return out;
}

/** Squares as good as they get: `values`, largest first, → `{ x, y, w, h }` in a box `w` × `h`. */
export function squares(values, w, height) {
  const all = values.reduce((n, v) => n + v, 0) || 1;
  const areas = values.map((v) => (v / all) * w * height);
  const out = [];
  let [x, y, bw, bh] = [0, 0, w, height];
  const worst = (row, side) => {
    const s = row.reduce((n, a) => n + a, 0);
    return Math.max(...row.map((a) => Math.max((side * side * a) / (s * s), (s * s) / (side * side * a))));
  };
  for (let i = 0; i < areas.length; ) {
    const side = Math.max(1e-6, Math.min(bw, bh));
    const row = [areas[i++]];
    while (i < areas.length && areas[i] > 0 && worst([...row, areas[i]], side) <= worst(row, side)) row.push(areas[i++]);
    const thick = row.reduce((n, a) => n + a, 0) / side;
    let at = 0;
    for (const a of row) {
      const long = a / thick || 0;
      out.push(bw >= bh ? { x, y: y + at, w: thick, h: long } : { x: x + at, y, w: long, h: thick });
      at += long;
    }
    if (bw >= bh) (x += thick), (bw -= thick);
    else (y += thick), (bh -= thick);
  }
  return out;
}

const dim = (p, r) => p.rows.some((x) => x.on) && !r?.on;
const say = (r) => r?.say && h("span", { class: "say" }, visible(r.say));

/** Lines and areas, over time. */
function overTime(p, lines) {
  const n = p.rows.length;
  const most = Math.max(1, ...p.rows.map((r) => r.value));
  const marks = ticks(most, p.measure === "files");
  const top = Math.max(most, marks.at(-1) ?? most);
  const at = (i) => (i + 0.5) / n;
  const up = (v) => 1 - v / top;
  const points = p.rows.map((r, i) => `${(100 * at(i)).toFixed(2)},${(100 * up(r.value)).toFixed(2)}`);
  const svg = draw("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": "true" });
  if (p.mark === "area") svg.append(draw("polygon", { class: "fill", points: `${points.join(" ")} ${100 * at(n - 1)},100 ${100 * at(0)},100` }));
  svg.append(draw("polyline", { class: "line", points: points.join(" "), "vector-effect": "non-scaling-stroke" }));
  const said = above(p, at, (r) => pct(1 - up(r.value)));
  return h(
    "div",
    { class: "plot plot-over", "aria-hidden": "true", style: said.style },
    grid(p, marks, up),
    svg,
    p.rows.map((r, i) =>
      h("span", { class: `slot ${r.on || r.say ? "strong" : ""}`, "data-i": i, "data-tip": tip(r.name, lines[i].value, r.say), style: `left:${pct(i / n)};width:${pct(1 / n)}` }, h("span", { class: "dot", style: `top:${pct(up(r.value))}` }))),
    said.view,
    ends(p, at),
  );
}

const grid = (p, marks, up) => marks.map((v) => h("span", { class: "grid", style: `top:${pct(up(v))}` }, h("span", null, p.measure === "files" ? count(v) : size(v))));
/** The names of the first, the middle and the last. */
const ends = (p, at) => {
  const n = p.rows.length;
  return h("span", { class: "ends" }, [0, Math.floor((n - 1) / 2), n - 1].filter((x, i, a) => a.indexOf(x) === i).map((i) => h("span", { style: `left:${pct(at(i))}`, class: i === 0 ? "first" : i === n - 1 ? "last" : "" }, p.rows[i].name)));
};

/** What is said at a point stands above the plot, clear of the marks, with a thin line down to it; two
 *  that are close stand one above the other. `foot`: how far above the bottom that line ends. */
function above(p, at, foot) {
  const said = p.rows.map((r, i) => ({ r, i })).filter((x) => x.r.say);
  let [before, floor] = [-Infinity, 0];
  for (const x of said) {
    floor = at(x.i) - before < 0.34 ? floor + 1 : 0;
    [x.floor, before] = [floor, at(x.i)];
  }
  const floors = said.length ? 1 + Math.max(...said.map((x) => x.floor)) : 0;
  return {
    style: floors ? `margin-top:${14 + 18 * floors}px` : null,
    view: said.map(({ r, i, floor: k }) => [h("span", { class: "lead", style: `left:${pct(at(i))};top:${-14 - 18 * k}px;bottom:${foot(r)}` }), h("span", { class: `label above ${at(i) > 0.5 ? "left" : ""}`, style: `${at(i) > 0.5 ? "right" : "left"}:${pct(at(i) > 0.5 ? 1 - at(i) : at(i))};top:${-20 - 18 * k}px` }, visible(r.say))]),
  };
}

/** Columns side by side: sizes, ages, or time. A few have their number on them, many a scale. */
const LEAST = ["<1M", "<10M", "<100M", "<1G", "<10G", "<100G", "100G+"];
function columns(p, lines) {
  const n = p.rows.length;
  const few = n <= 8;
  const most = Math.max(1, ...p.rows.map((r) => r.value));
  const marks = few ? [] : ticks(most, p.measure === "files");
  const top = Math.max(most, marks.at(-1) ?? most);
  const at = (i) => (i + 0.5) / n;
  const said = above(p, at, (r) => `calc(${pct(r.value / top)} + ${few ? 15 : 2}px)`);
  const below = (r) => (p.axis === "bins" ? LEAST[r.id] : p.axis === "span" ? SPANS[r.id]() : r.name);
  return h(
    "div",
    { class: `plot plot-columns ${few ? "few" : ""}`, "aria-hidden": "true", style: said.style },
    grid(p, marks, (v) => 1 - v / top),
    p.rows.map((r, i) => h("span", { class: `slot ${dim(p, r) ? "dim" : ""}`, "data-i": i, "data-tip": tip(r.name, lines[i].value, lines[i].share, r.say), style: `left:${pct(i / n)};width:${pct(1 / n)}` }, h("span", { class: "column", style: `height:${r.value ? `max(2px, ${pct(r.value / top)})` : 0}` }, few && h("span", { class: "worth" }, brief(p, r.value))), few && h("span", { class: "under" }, below(r)))),
    said.view,
    !few && ends(p, at),
  );
}

/** How strong a part of the most is, in percent: the words on it stay readable. */
const shade = (x) => Math.round(12 + 40 * Math.sqrt(x));

/** Months in a table of years, or days in one of weeks: the more was last changed then, the stronger. */
function calendar(p, lines, title) {
  const days = p.unit === "day";
  const most = Math.max(1, ...p.rows.map((r) => r.value));
  const table = new Map(); // what a line of it is called → its cells
  for (const [i, r] of p.rows.entries()) {
    const [y, m, d] = r.name.split("-").map(Number);
    const k = days ? (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7 : m - 1;
    const key = days ? new Date(Date.UTC(y, m - 1, d - k)).toISOString().slice(5, 10) : String(y);
    if (!table.has(key)) table.set(key, new Array(days ? 7 : 12).fill(null));
    table.get(key)[k] = i;
  }
  // (the first of January 2024 was a Monday)
  const heads = days ? Array.from({ length: 7 }, (_, k) => new Intl.DateTimeFormat(isEnglish() ? "en" : "zh-CN", { weekday: "narrow", timeZone: "UTC" }).format(Date.UTC(2024, 0, 1 + k))) : Array.from({ length: 12 }, (_, k) => String(k + 1));
  const cell = (i) => {
    if (i === null) return h("td", { class: "none" });
    const r = p.rows[i];
    return h("td", { "data-i": i, class: `${r.value ? "" : "zero"} ${r.on || r.say ? "strong" : ""}`, "data-tip": tip(r.name, lines[i].value, lines[i].share, r.say), "aria-label": `${r.name} ${lines[i].value}`, style: `--part:${shade(r.value / most)}%` }, days && h("span", { class: "day" }, String(Number(r.name.slice(8)))), h("span", { class: "much" }, r.value ? brief(p, r.value) : ""));
  };
  return [
    h("div", { class: `table heat calendar ${days ? "days" : "months"}`, tabindex: "0", role: "region", "aria-label": title }, h("table", null, h("thead", null, h("tr", null, h("td", null), heads.map((x) => h("th", { scope: "col" }, x)))), h("tbody", null, [...table].map(([name, cells]) => h("tr", null, h("th", { scope: "row" }, name), cells.map(cell)))))),
    h("p", { class: "scale muted", "aria-hidden": "true" }, t("少"), [0, 0.1, 0.35, 0.65, 1].map((x) => h("span", { class: x ? "" : "zero", style: `--part:${shade(x)}%` })), t("多")),
  ];
}

/** From each row to the kinds of files in it: as thick as there is of it. */
function flow(p, lines, reveal, marked) {
  const [HIGH, ROOM, GAP] = [150, 28, 5];
  const all = p.rows.reduce((n, r) => n + r.cells.reduce((m, v) => m + v, 0), 0) || 1;
  // (a small one still has room for its name, and stays as thin as it is)
  const stack = (values) => {
    let y = 0;
    return values.map((v) => {
      const at = { y, h: (v / all) * HIGH };
      y += Math.max(at.h, ROOM) + GAP;
      return at;
    });
  };
  const arrive = p.columns.map((_, k) => p.rows.reduce((n, r) => n + r.cells[k], 0));
  const [left, right] = [stack(p.rows.map((r) => r.cells.reduce((n, v) => n + v, 0))), stack(arrive)];
  const height = Math.max(...[left.at(-1), right.at(-1)].map((x) => x.y + Math.max(x.h, ROOM)));
  const ink = (k) => ofColumn(p, k);
  const svg = draw("svg", { viewBox: `0 0 100 ${height}`, preserveAspectRatio: "none", "aria-hidden": "true" });
  const landed = right.map((x) => x.y);
  for (const [i, r] of p.rows.entries()) {
    let from = left[i].y;
    for (const [k, v] of r.cells.entries()) {
      if (!v) continue;
      const [thick, to] = [(v / all) * HIGH, landed[k]];
      const band = draw("path", { class: `band ${dim(p, r) ? "dim" : ""}`, d: `M0,${from} C50,${from} 50,${to} 100,${to} L100,${to + thick} C50,${to + thick} 50,${from + thick} 0,${from + thick} Z`, "data-i": i, "data-k": k, "data-tip": tip(`${r.name} → ${p.columns[k]}`, amount(p, v)) });
      band.style.fill = ink(k);
      svg.append(band);
      from += thick;
      landed[k] += thick;
    }
  }
  const node = (x, colour) => h("span", { class: "node", style: `top:${x.y}px;height:${Math.max(1, x.h)}px;background:${colour}` });
  return h(
    "div",
    { class: "plot plot-flow", style: `height:${height}px` },
    h("div", { class: "side" }, p.rows.map((r, i) => h("div", { class: `stop ${dim(p, r) ? "dim" : ""}`, "data-i": i, style: `top:${left[i].y}px` }, h("span", { class: "called" }, r.path ? pathLink(r.name, `${t("在视图里定位")}\n${visible(r.path)}`, () => reveal(r.path, r.scan), {}, false) : h("bdi", null, visible(r.name)), marked(r)), h("span", { class: "muted" }, lines[i].value)))),
    h("div", null, svg, h("div", { class: "nodes" }, left.map((x) => node(x, "var(--muted)"))), h("div", { class: "nodes right" }, right.map((x, k) => node(x, ink(k))))),
    h("div", { class: "side" }, p.columns.map((name, k) => h("div", { class: "stop", "data-k": k, style: `top:${right[k].y}px` }, h("span", { class: "called" }, name), h("span", { class: "muted" }, amount(p, arrive[k]))))),
  );
}

/** Single files by when they were last changed and how large they are. */
/** Marks on an axis of how long ago. */
const AGO = [[7, () => t("1 周前")], [30, () => t("1 个月前")], [182, () => t("半年前")], [365, () => t("1 年前")], [1095, () => t("3 年前")], [1825, () => t("5 年前")]];
/** Which points have their name beside them, where the model gave none: the largest, as long as they don't lie on
 *  each other. */
function outstanding(p, across, up) {
  if (p.rows.some((r) => r.say || r.on)) return new Set(p.rows.filter((r) => r.on));
  const out = [];
  for (const r of p.rows.slice(0, 8)) if (out.length < 3 && r.name.length < 60 && out.every((x) => Math.abs(up(x.value) - up(r.value)) > 0.14 || Math.abs(across(x.at) - across(r.at)) > 0.45)) out.push(r);
  return new Set(p.rows.length > 4 ? out : p.rows);
}
function dots(c, p, lines, reveal) {
  const times = p.rows.map((r) => r.at);
  const [from, to] = [Math.min(...times), Math.max(...times)];
  const [least, most] = [Math.min(...p.rows.map((r) => r.value)), Math.max(...p.rows.map((r) => r.value))];
  const log = most / least > 50;
  const f = log ? Math.log2 : (v) => v;
  const [lo, hi] = [log ? f(least) - 0.5 : 0, f(most) + (log ? 0.5 : most * 0.05)];
  const up = (v) => 1 - (f(v) - lo) / (hi - lo || 1);
  // (all of one day: in the middle)
  const edge = p.sized ? 0.07 : 0.03;
  // (how long ago, not on which day: a year ago and five are as far apart as a week and a month, or all that is of the
  // last months would lie in one heap)
  const now = Math.max(to, c.at ?? to) + 86_400;
  const long = to - from > 200 * 86_400;
  const f_ = (s) => (long ? -Math.log((now - s) / 86_400 + 6) : s);
  const across = (s) => (to - from < 86_400 ? 0.5 : edge + (1 - 2 * edge) * ((f_(s) - f_(from)) / (f_(to) - f_(from))));
  const since = long ? AGO.map(([d, name]) => [now - d * 86_400, name()]).filter(([s]) => s > from && s < to) : [];
  const marks = log ? [0, 1, 2, 3, 4].map((n) => units.base ** n).flatMap((u) => [u, 32 * u]).filter((v) => v > least && v < most) : ticks(most, p.measure === "files");
  const day = (s) => new Date(s * 1000).toISOString().slice(0, 7);
  const named = outstanding(p, across, up);
  // (of two that are called the same the folder tells them apart)
  const last = p.rows.map((r) => nameOf(r.path ?? r.name));
  const called = (r) => {
    const name = nameOf(r.path ?? r.name);
    return r.path && last.indexOf(name) !== last.lastIndexOf(name) ? shortOf(r.path, true) : name;
  };
  const crowd = Math.max(1, ...p.rows.map((r) => r.files ?? 0));
  const look = (r) => `${p.sized ? `--d:${(7 + 27 * Math.sqrt((r.files ?? 1) / crowd)).toFixed(1)}px;` : ""}${inkOf(p, r) ? `--ink:${inkOf(p, r)};` : ""}`;
  return h(
    "div",
    { class: `plot plot-dots ${p.sized ? "sized" : ""}`, "aria-hidden": "true" },
    grid({ measure: "size" }, marks.filter((v) => up(v) >= 0).slice(-4), up),
    // the small ones on top, or a large one hides them
    p.rows.map((r, i) => h("span", { class: `spot ${dim(p, r) ? "dim" : ""}`, "data-i": i, "data-tip": tip(r.name, lines[i].value, new Date(r.at * 1000).toISOString().slice(0, 10), r.files !== undefined && t("{n} 个文件", { n: count(r.files) })), style: `left:${pct(across(r.at))};top:${pct(up(r.value))};${look(r)}`, onclick: () => r.path && reveal(r.path, r.scan) }, (r.say || named.has(r)) && h("span", { class: `label ${across(r.at) > 0.5 ? "left" : ""} ${r.say ? "" : "name"}` }, visible(r.say ?? called(r))))),
    since.length ? h("span", { class: "ends" }, since.map(([s, name]) => h("span", { style: `left:${pct(across(s))}` }, name))) : h("span", { class: "ends" }, h("span", { class: "first", style: "left:0" }, day(from)), h("span", { class: "last", style: "left:100%" }, day(to))),
  );
}

/** How long ago something was changed, in the colours the map has for it: from today (0) to more than a year (4). */
const AGED = [() => t("1 天内"), () => t("1 天到 1 周"), () => t("1 周到 1 个月"), () => t("1 个月到 1 年"), () => t("1 年以上")];
const ofAge = (band) => (band === undefined ? "var(--rest)" : `var(--age-${band})`);
/** What a column of a table or a stack is painted with: a class, a span of time, or just the next colour. */
const ofColumn = (p, k) => (p.cols[k].class ? ofKind(p.cols[k].class) : p.spans ? ofSpan(k) : p.cols[k].below ? `var(--cat-${(k % 6) + 1})` : "var(--rest)");
const key = (all) => h("p", { class: "kinds muted" }, all.map(([colour, name]) => h("span", null, h("span", { class: "swatch", "aria-hidden": "true", style: `background:${colour}` }), name)));
/** What the colours of the rows say. */
const colourKey = (p) => (p.color === "ages" ? key(AGED.map((name, i) => [ofAge(i), name()]).filter((_, i) => p.rows.some((x) => x.age === i))) : p.kinds?.length ? legend(p.kinds) : null);
const inkOf = (p, row) => (p.color === "ages" ? ofAge(row.age) : p.color === "kinds" && row.kind ? ofKind(row.kind) : null);

const ofKind = (id) => `var(--class-${id}, var(--class-other))`;
const legend = (kinds) => h("p", { class: "kinds muted" }, kinds.map((id) => h("span", null, h("span", { class: "swatch", "aria-hidden": "true", style: `background:${ofKind(id)}` }), CLASS_NAMES[id]?.() ?? id)));

function tree(p, lines, reveal) {
  const boxes = squares(lines.map((l) => l.bytes), 320, 170);
  return h(
    "div",
    { class: "plot plot-tree", "aria-hidden": "true" },
    boxes.map((b, i) => {
      const r = lines[i].row;
      const room = b.w > 44 && b.h > 18;
      return h(
        "span",
        { class: `box-of ${room ? "room" : ""} ${r?.est ? "est" : ""} ${r?.path ? "go" : ""} ${dim(p, r) || !r ? "dim" : ""}`, "data-i": i, "data-tip": tip(lines[i].name, lines[i].value, lines[i].share), onclick: () => r?.path && reveal(r.path, r.scan), style: `left:${pct(b.x / 320)};top:${pct(b.y / 170)};width:${pct(b.w / 320)};height:${pct(b.h / 170)};${r && inkOf(p, r) ? `--ink:${inkOf(p, r)};--part:62%` : `--part:${Math.round(38 - (24 * i) / Math.max(1, boxes.length - 1))}%`}` },
        room && h("bdi", null, visible(lines[i].name)),
        room && b.h > 34 && h("span", null, lines[i].value),
      );
    }),
  );
}

/** The spans of time in the head of a narrow column. */
const SPANS = [() => t("<30 天"), () => t("<半年"), () => t("<1 年"), () => t("<2 年"), () => t("<5 年"), () => t("5 年+")];
/** `12.3G`: a size for a small cell. */
const brief = (p, v) => (p.measure === "files" ? (v >= 1000 ? `${(v / 1000).toFixed(v < 1e4 ? 1 : 0)}k` : String(v)) : v < units.base ? (v ? "<1K" : "") : size(v).replace(/^(\d\d+)\.\d/, "$1").replace(/ (.)B$/, "$1"));

function heat(p, lines, reveal, marked, title) {
  const most = Math.max(1, ...p.rows.flatMap((r) => r.cells));
  return h(
    "div",
    { class: "table heat", tabindex: "0", role: "region", "aria-label": title },
    h(
      "table",
      null,
      h("thead", null, h("tr", null, h("td", null), p.columns.map((c, k) => h("th", { scope: "col", title: c, "aria-label": c }, p.spans ? SPANS[k]() : c)))),
      h(
        "tbody",
        null,
        p.rows.map((r, i) =>
          h(
            "tr",
            { "data-i": i },
            h("th", { scope: "row", title: visible(r.path ?? r.name) }, r.path ? h("button", { type: "button", class: "link", onclick: () => reveal(r.path, r.scan) }, h("bdi", null, visible(r.name))) : h("bdi", null, visible(r.name)), marked(r), trueOf(r) && h("small", { class: "muted", title: visible(trueOf(r)) }, visible(trueOf(r)))),
            r.cells.map((v, k) => h("td", { "data-k": k, "data-tip": tip(r.name, p.columns[k], amount(p, v)), "aria-label": amount(p, v), style: `--part:${Math.round(48 * Math.sqrt(v / most))}%` }, brief(p, v))),
          ),
        ),
      ),
    ),
  );
}

/** The bar beside a row: from the start, both ways from the middle, or where it floats; cut into its columns, from
 *  where the one before ended, from then to now, or what is used of a drive. */
function barOf(p, r, scale) {
  if (!r) return null;
  const cls = `${r.est ? "est" : ""} ${dim(p, r) ? "dim" : ""}`;
  const own = inkOf(p, r);
  if (p.mark === "stack") {
    const top = scale;
    return h("span", { class: `bar-of cut ${cls}`, "aria-hidden": "true" }, r.cells.map((v, k) => v > 0 && h("span", { "data-k": k, "data-tip": tip(r.name, p.columns[k], amount(p, v)), style: `width:${pct(v / top)};--ink:${ofColumn(p, k)}` })));
  }
  if (p.mark === "pareto") {
    const before = p.rows.slice(0, r.rest ? undefined : p.rows.indexOf(r)).reduce((n, x) => n + x.value, 0);
    return h("span", { class: `bar-of ladder ${cls}`, "aria-hidden": "true" }, h("span", { class: "past", style: `width:${pct(before / p.total)}` }), h("span", { style: `width:${pct(Math.max(0.004, r.value / p.total))};${r.rest ? "--ink:var(--rest)" : own ? `--ink:${own}` : ""}` }));
  }
  if (p.mark === "before_after") {
    const top = scale;
    const [a, b] = [r.was / top, r.now / top];
    return h("span", { class: `bar-of moved ${b < a ? "less" : "grown"} ${cls}`, "aria-hidden": "true" }, h("span", { class: "way", style: `left:${pct(Math.min(a, b))};width:${pct(Math.abs(b - a))}` }), h("span", { class: "then", style: `left:${pct(a)}` }), h("span", { class: "now", style: `left:${pct(b)}` }));
  }
  if (p.mark === "drives") {
    const top = Math.max(1, ...p.rows.map((x) => x.total));
    return h("span", { class: `bar-of holds ${r.value > 0.9 * r.total ? "tight" : ""} ${cls}`, "aria-hidden": "true", style: `width:${pct(Math.max(0.02, r.total / top))}` }, h("span", { style: `width:${pct(r.value / r.total)}` }));
  }
  if (p.mark === "waterfall") {
    const base = p.base ?? 0;
    const top = Math.max(1, ...p.rows.map((x) => Math.max(x.from, x.end))) - base;
    const [a, b] = [Math.max(0, Math.min(r.from, r.end) - base) / top, (Math.max(r.from, r.end) - base) / top];
    return h("span", { class: `bar-of float ${base ? "broken" : ""} ${r.stand ? "stands" : r.value < 0 ? "less" : "grown"} ${cls}`, "aria-hidden": "true" }, h("span", { style: `margin-left:${pct(a)};width:${pct(Math.max(0.004, b - a))}` }));
  }
  const part = Math.abs(r.value) / scale;
  if (p.measure === "change" || p.rows.some((x) => x.value < 0)) return h("span", { class: `bar-of both ${r.value < 0 ? "less" : "grown"} ${cls}`, "aria-hidden": "true" }, h("span", { style: `width:${pct(part / 2)}` }));
  return h("span", { class: `bar-of ${cls}`, "aria-hidden": "true" }, h("span", { style: `width:${pct(Math.max(0.005, part))};${own ? `--ink:${own}` : ""}` }));
}

/** @param marks path → what SpaceKnife itself says (doubt.js) */
function panelView(c, p, reveal, marks, scale) {
  const lines = linesOfPanel(p);
  const n = p.rows.length;
  const placesOf = (r) => r?.members?.map((m) => m.path) ?? [r?.path];
  const worst = (r) => placesOf(r).map((x) => marks.get(x)).filter(Boolean).sort((a, b) => (b.cleanup === "keep") - (a.cleanup === "keep") || !!b.what - !!a.what)[0];
  const marked = (r) => (r?.stand ? null : worst(r) ? sign(worst(r), true) : c.unsure && r?.members && r.count > r.members.length && sign({ cleanup: "unchecked" }, true));
  const some = p.rows.some((r) => r.on);
  // (one that stands out has the full colour, the others together the pale end)
  const own = p.rows.filter((r) => !r.away).length;
  const colours = lines.map((l, i) => (l.what === "free" ? "var(--free)" : !l.row ? "var(--rest)" : l.row.pack ? "color-mix(in oklab, var(--class-image) 50%, var(--surface))" : l.row.away ? "var(--class-image)" : p.mark === "capacity" && !some ? tint(1 - i / Math.max(1, own - 1)) : some ? (l.row.on ? "var(--accent)" : tint(0.25 * (1 - i / Math.max(1, n - 1)))) : l.row.id && !p.axis ? `var(--class-${l.row.id}, var(--class-other))` : tint(p.axis ? i / Math.max(1, n - 1) : 1 - i / Math.max(1, n - 1))));
  const title = visible(c.panels.length > 1 ? nameOfPanel(p) : c.title);
  if (p.color) lines.forEach((l, i) => l.row && inkOf(p, l.row) && !l.row.pack && (colours[i] = inkOf(p, l.row)));
  const swatches = ["strip", "capacity"].includes(p.mark) ? colours : p.color ? lines.map((l) => (l.row && inkOf(p, l.row)) || "var(--rest)") : null;
  const few = telling(p, 12).map((l) => ({ ...l, i: p.rows.indexOf(l.row) }));
  const shown = p.mark !== "capacity" && few.length < lines.length ? few : lines;
  const table = () =>
    rowsOf(shown.map((l) => ({ ...l, path: l.row?.path, scan: l.row?.scan ?? c.scan, note: noteOf(l.row, marks, c, reveal, p), on: l.row?.on, called: l.row?.named, after: [marked(l.row), say(l.row)], bar: BARS.includes(p.mark) && (l.row ? barOf(p, l.row, scale) : p.mark === "pareto" && barOf(p, { value: l.bytes, name: l.name, rest: true }, scale)) })), { title, change: p.measure === "change", share: lines.some((l) => l.share), colours: swatches, reveal });
  // (a mark is seen at once)
  const numbers = () => h("details", { class: "numbers", open: shown.some((l) => l.row && marked(l.row)) || null }, h("summary", null, icon("right", 12), t("看数字")), table(), lines.length > shown.length && h("p", { class: "muted small" }, t("只列出最大的 {n} 个，一共 {m} 个。", { n: shown.length, m: lines.length })));
  const strip = () => h("div", { class: "strip", "aria-hidden": "true" }, lines.map((l, i) => l.bytes > 0 && h("span", { "data-i": i, class: l.what === "free" ? "free" : null, "data-tip": tip(l.name, l.value, l.share), style: `flex:${l.bytes} 1 0;--ink:${colours[i]}` })));
  const levelled = { ink: (x) => inkOf(p, x) ?? inkOf(p, p.rows.find((y) => y.level === 1 && y.branch === x.branch) ?? x) ?? tint(1 - x.level / 6), tip: (x) => tip(x.name, amount(p, x.value), percent(x.value, p.total)), go: (x) => x.path && reveal(x.path, x.scan), dim: (x) => dim(p, x) };
  const graphic = {
    strip: () => [strip(), table(), colourKey(p)],
    capacity: () => [strip(), table(), freed(p) != null && h("p", { class: "muted small" }, freedWords(p))],
    histogram: () => [columns(p, lines), numbers()],
    calendar: () => [calendar(p, lines, title), numbers()],
    // (what a name of the model's stands for is seen at once)
    flow: () => [flow(p, lines, reveal, marked), p.rows.some((r) => trueOf(r)) && table(), h("details", { class: "numbers" }, h("summary", null, icon("right", 12), t("看数字")), heat(p, lines, reveal, () => null, title))],
    bars: () => [table(), colourKey(p)],
    waterfall: () => table(),
    pareto: () => [table(), colourKey(p)],
    stack: () => [key(p.columns.map((name, k) => [ofColumn(p, k), name])), table(), h("details", { class: "numbers" }, h("summary", null, icon("right", 12), t("看数字")), heat(p, lines, reveal, () => null, title))],
    before_after: () => [p === c.panels.find((x) => x.mark === "before_after") && h("p", { class: "kinds muted", "aria-hidden": "true" }, h("span", null, h("span", { class: "point then" }), t("以前")), h("span", null, h("span", { class: "point now" }), t("现在"))), table()],
    drives: () => table(),
    flame: () => [flameOf(p, levelled), colourKey(p), numbers()],
    polar: () => [polarOf(p, levelled), colourKey(p), numbers()],
    line: () => [overTime(p, lines), numbers()],
    area: () => [overTime(p, lines), numbers()],
    scatter: () => [dots(c, p, lines, reveal), p.sized && h("p", { class: "muted small" }, t("点越大，里面的文件越多。")), colourKey(p), numbers()],
    tree: () => [tree(p, lines, reveal), colourKey(p), lines.length > 8 && !p.rows.some((r) => trueOf(r) || marked(r)) ? numbers() : table()],
    heat: () => heat(p, lines, reveal, marked, title),
  }[p.mark];
  // (one panel alone: that stands in the caption)
  const view = h("section", { class: "panel" }, c.panels.length > 1 && h("div", { class: "head" }, h("span", { class: "strong" }, title !== visible(c.title) && !c.panels.slice(0, c.panels.indexOf(p)).some((x) => nameOfPanel(x) === nameOfPanel(p)) && title, p.title_est && numberSign("est")), h("span", { class: "muted" }, wholeOf(p))), fromOf(p) && h("p", { class: "muted source", title: visible(fromOf(p)) }, visible(fromOf(p, p === c.panels[0] ? null : c.panels[0].from.at(-1)?.path))), graphic(), cutOf(p) && h("p", { class: "muted small" }, visible(cutOf(p))));
  // every mark says what it stands for: a row, a column, or where the two meet
  for (const e of view.querySelectorAll("[data-i], [data-k]")) {
    const i = e.closest("[data-i]")?.dataset.i;
    const row = i === undefined ? null : lines[i]?.row;
    if (i === undefined || row) traced(e, () => traceOf(c, p, row, e.dataset.k === undefined ? null : Number(e.dataset.k)));
    // (what is left over is nowhere in particular, but for the free space)
    else traced(e, () => (lines[i]?.what === "free" && p.mark === "capacity" ? { scan_id: c.scan, special: "free" } : null));
  }
  // the row of what is selected on the map
  view.pick = (path) => {
    const at = path ? rowWith(lines.map((l) => l.row), path) : -1;
    for (const e of view.querySelectorAll("[data-i]")) e.classList.toggle("mine", e.dataset.i === String(at));
  };
  return view;
}

/** Forms that are rows with something beside each. */
const BARS = ["bars", "waterfall", "stack", "pareto", "before_after", "drives"];

/** What stands below a row: whose word it is, and what it really is. */
function noteOf(r, marks, c, reveal, p) {
  if (!r) return null;
  if (p.mark === "before_after") return `${size(r.was)} → ${size(r.now)}`;
  if (p.mark === "drives") return t("还空着 {size}", { size: size(r.free) });
  // (where half of it is reached, and four fifths: that is what the form is about)
  if (p.mark === "pareto" && !r.note && !trueOf(r)) {
    const n = p.rows.slice(0, p.rows.indexOf(r)).reduce((m, x) => m + x.value, 0);
    if ([0.5, 0.8].some((x) => n < x * p.total && n + r.value >= x * p.total)) return t("到这里一共 {share}", { share: percent(n + r.value, p.total) });
    return null;
  }
  const is = r.group ? whatIs(r, marks, c, reveal) : null;
  if (!r.note) return is ?? whatIs(r, marks, c, reveal);
  return is ? h("span", { class: "why" }, visible(r.note), is) : r.note;
}

/** What a row is made of, those with a mark first, then the largest. */
function listOf(r, marks, c, reveal) {
  const first = (m) => (marks.has(m.path) ? 0 : 1);
  const all = [...r.members].sort((a, b) => first(a) - first(b) || b.value - a.value);
  return h("ul", null, all.map((m) => h("li", null, traced(pathLink(m.path, t("在视图里定位"), () => reveal(m.path, r.scan ?? c.scan)), () => ({ scan_id: r.scan ?? c.scan, paths: [m.path] })), marks.has(m.path) && sign(marks.get(m.path), true), h("span", { class: "muted" }, ` ${size(m.value)}`))), r.count > all.length && h("li", { class: "muted" }, t("还有 {n} 项太多，没有列出来", { n: count(r.count - all.length) })));
}

/** What a row really is, beside the name the model gave it: of a group all that is in it, those with a
 *  mark first, then the largest. */
function whatIs(r, marks, c, reveal) {
  const words = trueOf(r);
  const many = r.members?.length > 2;
  const list = () => listOf(r, marks, c, reveal);
  if (r.made !== undefined && (r.made.length > SHORT || many)) return h("details", { class: "members" }, h("summary", { title: t("看怎么算的") }, h("span", null, visible(words)), icon("right", 12)), r.made.length > SHORT && h("p", { class: "muted" }, visible(r.made)), r.members?.length > 0 && list());
  if (r.est || r.made !== undefined) return h("span", { class: "why" }, visible(words));
  if (!words || !r.members || r.members.length < 2) return words;
  return h("details", { class: "members" }, h("summary", { title: t("看里面有什么") }, h("span", null, visible(words)), icon("right", 12)), list());
}

/** The whole of a panel, in words; "" where a sum says nothing. */
function wholeOf(p) {
  // (what is estimated is never in one sum with what was measured)
  if (p.guessed > 0 && p.mark === "bars") return p.total > 0 ? t("扫描 {a}，另有估的约 {b}", { a: amount(p, p.total), b: amount(p, p.guessed) }) : t("都是估的，约 {b}", { b: amount(p, p.guessed) });
  if (p.total == null || ["scatter", "heat", "waterfall", "before_after", "drives"].includes(p.mark) || (p.rows.length < 2 && !p.rest && !p.free)) return "";
  if (p.mark === "capacity") return t("共 {size}", { size: amount(p, p.total) });
  return p.measure === "change" ? amount(p, p.total) : t("合计 {size}", { size: amount(p, p.total) });
}

/** One below the other in their order; where there is room, in two columns. */
function panelsOf(c, reveal, marks) {
  const scales = scalesOf(c);
  const all = c.panels.map((p) => panelView(c, p, reveal, marks, scales.of(p)));
  if (all.length < 2) return h("div", { class: "panels" }, all);
  const side = sides(c.panels.map(heightOf));
  all.forEach((e, i) => (e.style.order = String(i)));
  return h("div", { class: "panels several" }, h("div", { class: "both" }, [0, 1].map((x) => h("div", { class: "lane" }, all.filter((_, i) => side[i] === x)))));
}

/** About how high a panel comes out, in pixels: only to put them side by side. */
function heightOf(p) {
  const n = p.rows.length + (p.rest ? 1 : 0) + (p.free ? 1 : 0);
  const told = p.rows.filter((r) => trueOf(r) || r.note).length;
  const rows = 26 * n + 19 * told;
  return 50 + ({ stack: rows + 34 + 10 * n, pareto: rows + 29 * n, before_after: rows + 50 + 29 * n, drives: rows + 29 * n, flame: 60 + 25 * (1 + Math.max(...p.rows.map((r) => r.level ?? 0))), polar: 300, bars: rows + 10 * n, waterfall: rows + 10 * n, strip: rows + 24, capacity: rows + 50, tree: 184 + (n > 8 && !told ? 20 : rows), heat: 30 + 28 * n, flow: 60 + 33 * n + (told ? rows : 0), calendar: 70 + (p.unit === "day" ? 36 * 5 : 24 * Math.ceil(n / 12)) }[p.mark] ?? 190);
}

/** Which of two columns each panel goes into, so that they come out as alike in height as they can; the
 *  first panel into the first. */
export function sides(heights) {
  let best = [Infinity, []];
  for (let k = 0; k < 2 ** (heights.length - 1); k++) {
    const side = heights.map((_, i) => (i ? (k >> (i - 1)) & 1 : 0));
    const high = Math.max(...[0, 1].map((x) => heights.reduce((n, h, i) => n + (side[i] === x ? h : 0), 0)));
    if (high < best[0]) best = [high, side];
  }
  return best[1];
}

/** @param reveal `(path, scan)`: shows an item in the view */
export function designView(c, reveal) {
  if (!sound(c)) return h("p", { class: "muted small" }, t("这张图存下来的内容不完整，画不出来。"));
  const marks = new Map((c.unsure ?? []).map((u) => [u.path, u]));
  const said = new Map((c.unsure ?? []).map((u) => [opinion(u), u]));
  const figure = h(
    "figure",
    { class: "chart design" },
    h("figcaption", null, h("span", { class: "strong" }, visible(c.title), c.title_est && numberSign("est")), c.panels.length === 1 && h("span", { class: "muted" }, wholeOf(c.panels[0]))),
    panelsOf(c, reveal, marks),
    h("p", { class: "muted made" }, madeBy(c)),
    [...said].map(([words, u]) => h("p", { class: "muted small unsure-note" }, sign(u), " ", words, t("。删之前自己看一眼。"))),
    c.unsure && partly(c) && h("p", { class: "muted small unsure-note" }, sign({ cleanup: "unchecked" }), " ", t("有的组里项太多，只核对了最大的一些。")),
  );
  for (const p of figure.querySelectorAll(".panel")) linkUp(p);
  figure.pick = (path, scan) => figure.querySelectorAll(".panel").forEach((p) => p.pick(scan === c.scan ? path : ""));
  // what one points at, in words
  const bubble = h("span", { class: "tip", role: "presentation", hidden: true });
  figure.append(bubble);
  figure.addEventListener("pointermove", (e) => {
    const of = e.target.closest?.("[data-tip]");
    bubble.hidden = !of;
    if (!of) return;
    bubble.textContent = of.dataset.tip;
    const box = figure.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top];
    bubble.style.left = `${Math.max(4, Math.min(x + 10, box.width - bubble.offsetWidth - 4))}px`;
    bubble.style.top = `${y > 44 ? y - bubble.offsetHeight - 8 : y + 18}px`;
  });
  figure.addEventListener("pointerleave", () => (bubble.hidden = true));
  return figure;
}
