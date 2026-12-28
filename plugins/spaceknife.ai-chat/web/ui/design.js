// Draws a chart that a model designed (core/design.js). How it looks is decided here, whatever was
// asked for: one hue from strong to pale, the program's colours for kinds of files, stripes for what
// the model only estimates. Every number also stands in rows of text, which are the chart's table.

import { amount, cutOf, fromOf, linesOfPanel, madeBy, sound, trueOf } from "../core/design.js";
import { partly } from "../core/doubt.js";
import { CLASS_NAMES } from "../core/charts.js";
import { count, size, t } from "../core/i18n.js";
import { linkUp, tint, rowsOf } from "./chart.js";
import { h, icon, pathLink, visible } from "./dom.js";
import { opinion, sign } from "./markdown.js";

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
  if (!plain) while (most / unit >= 1024 && unit < 1024 ** 4) unit *= 1024;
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
  const label = (v) => (p.measure === "files" ? String(v) : size(v));
  // what is said at a point stands above the plot, clear of the line, with a thin one down to it; two
  // that are close stand one above the other
  const said = p.rows.map((r, i) => ({ r, i })).filter((x) => x.r.say);
  let [before, floor] = [-Infinity, 0];
  for (const x of said) {
    floor = at(x.i) - before < 0.34 ? floor + 1 : 0;
    [x.floor, before] = [floor, at(x.i)];
  }
  const floors = said.length ? 1 + Math.max(...said.map((x) => x.floor)) : 0;
  return h(
    "div",
    { class: "plot plot-over", "aria-hidden": "true", style: floors ? `margin-top:${14 + 18 * floors}px` : null },
    marks.map((v) => h("span", { class: "grid", style: `top:${pct(up(v))}` }, h("span", null, label(v)))),
    svg,
    p.rows.map((r, i) =>
      h("span", { class: `slot ${r.on || r.say ? "strong" : ""}`, "data-i": i, "data-tip": tip(r.name, lines[i].value, r.say), style: `left:${pct(i / n)};width:${pct(1 / n)}` }, h("span", { class: "dot", style: `top:${pct(up(r.value))}` }))),
    said.map(({ r, i, floor: k }) => [h("span", { class: "lead", style: `left:${pct(at(i))};top:${-14 - 18 * k}px;bottom:${pct(1 - up(r.value))}` }), h("span", { class: `label above ${at(i) > 0.5 ? "left" : ""}`, style: `${at(i) > 0.5 ? "right" : "left"}:${pct(at(i) > 0.5 ? 1 - at(i) : at(i))};top:${-20 - 18 * k}px` }, visible(r.say))]),
    h("span", { class: "ends" }, [0, Math.floor((n - 1) / 2), n - 1].filter((x, i, a) => a.indexOf(x) === i).map((i) => h("span", { style: `left:${pct(at(i))}`, class: i === 0 ? "first" : i === n - 1 ? "last" : "" }, p.rows[i].name))),
  );
}

/** Single files by when they were last changed and how large they are. */
function dots(p, lines, reveal) {
  const times = p.rows.map((r) => r.at);
  const [from, to] = [Math.min(...times), Math.max(...times)];
  const [least, most] = [Math.min(...p.rows.map((r) => r.value)), Math.max(...p.rows.map((r) => r.value))];
  const log = most / least > 50;
  const f = log ? Math.log2 : (v) => v;
  const [lo, hi] = [log ? f(least) - 0.5 : 0, f(most) + (log ? 0.5 : most * 0.05)];
  const up = (v) => 1 - (f(v) - lo) / (hi - lo || 1);
  // (all of one day: in the middle)
  const across = (s) => (to - from < 86_400 ? 0.5 : 0.03 + 0.94 * ((s - from) / (to - from)));
  const marks = log ? [1, 1024, 1024 ** 2, 1024 ** 3, 1024 ** 4].flatMap((u) => [u, 32 * u]).filter((v) => v > least && v < most) : ticks(most, p.measure === "files");
  const day = (s) => new Date(s * 1000).toISOString().slice(0, 7);
  return h(
    "div",
    { class: "plot plot-dots", "aria-hidden": "true" },
    marks.slice(-4).map((v) => h("span", { class: "grid", style: `top:${pct(up(v))}` }, h("span", null, size(v)))),
    // the small ones on top, or a large one hides them
    p.rows.map((r, i) => h("span", { class: `spot ${dim(p, r) ? "dim" : ""}`, "data-i": i, "data-tip": tip(r.name, lines[i].value, new Date(r.at * 1000).toISOString().slice(0, 10)), style: `left:${pct(across(r.at))};top:${pct(up(r.value))}`, onclick: () => r.path && reveal(r.path, r.scan) }, r.say && h("span", { class: `label ${across(r.at) > 0.5 ? "left" : ""}` }, visible(r.say)))),
    h("span", { class: "ends" }, h("span", { class: "first", style: "left:0" }, day(from)), h("span", { class: "last", style: "left:100%" }, day(to))),
  );
}

const ofKind = (id) => `var(--class-${id}, var(--class-other))`;
const legend = (kinds) => h("p", { class: "kinds muted" }, kinds.map((id) => h("span", null, h("span", { class: "swatch", "aria-hidden": "true", style: `background:${ofKind(id)}` }), CLASS_NAMES[id]?.() ?? id)));

function tree(p, lines, reveal) {
  const all = lines.map((l) => (l.row ? l.row.value : p.rest.value));
  const boxes = squares(all, 320, 170);
  return h(
    "div",
    { class: "plot plot-tree", "aria-hidden": "true" },
    boxes.map((b, i) => {
      const r = lines[i].row;
      const room = b.w > 44 && b.h > 18;
      return h(
        "span",
        { class: `box-of ${room ? "room" : ""} ${r?.est ? "est" : ""} ${r?.path ? "go" : ""} ${dim(p, r) || !r ? "dim" : ""}`, "data-i": i, "data-tip": tip(lines[i].name, lines[i].value, lines[i].share), onclick: () => r?.path && reveal(r.path, r.scan), style: `left:${pct(b.x / 320)};top:${pct(b.y / 170)};width:${pct(b.w / 320)};height:${pct(b.h / 170)};${r?.kind ? `--ink:${ofKind(r.kind)};--part:62%` : `--part:${Math.round(38 - (24 * i) / Math.max(1, boxes.length - 1))}%`}` },
        room && h("bdi", null, visible(lines[i].name)),
        room && b.h > 34 && h("span", null, lines[i].value),
      );
    }),
  );
}

/** `12.3G`: a size for a small cell. */
/** The spans of time in the head of a narrow column. */
const SPANS = [() => t("<30 天"), () => t("<半年"), () => t("<1 年"), () => t("<2 年"), () => t("<5 年"), () => t("5 年+")];
const brief = (p, v) => (p.measure === "files" ? (v >= 1000 ? `${(v / 1000).toFixed(v < 1e4 ? 1 : 0)}k` : String(v)) : v < 1024 ? (v ? "<1K" : "") : size(v).replace(/^(\d\d+)\.\d/, "$1").replace(/ (.)B$/, "$1"));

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
            h("th", { scope: "row", title: visible(r.path) }, h("button", { type: "button", class: "link", onclick: () => reveal(r.path, r.scan) }, h("bdi", null, visible(r.name))), marked(r)),
            r.cells.map((v, k) => h("td", { "data-tip": tip(r.name, p.columns[k], amount(p, v)), "aria-label": amount(p, v), style: `--part:${Math.round(48 * Math.sqrt(v / most))}%` }, brief(p, v))),
          ),
        ),
      ),
    ),
  );
}

/** The bar beside a row: from the start, both ways from the middle, or where it floats. */
function barOf(p, r) {
  if (!r) return null;
  const cls = `${r.est ? "est" : ""} ${dim(p, r) ? "dim" : ""}`;
  if (p.mark === "waterfall") {
    const top = Math.max(1, ...p.rows.map((x) => Math.max(x.from, x.end)));
    const [a, b] = [Math.min(r.from, r.end) / top, Math.max(r.from, r.end) / top];
    return h("span", { class: `bar-of float ${r.stand ? "" : r.value < 0 ? "less" : "grown"} ${cls}`, "aria-hidden": "true" }, h("span", { style: `margin-left:${pct(a)};width:${pct(Math.max(0.004, b - a))}` }));
  }
  const most = Math.max(1, ...p.rows.map((x) => Math.abs(x.value)));
  const part = Math.abs(r.value) / most;
  if (p.measure === "change" || p.rows.some((x) => x.value < 0)) return h("span", { class: `bar-of both ${r.value < 0 ? "less" : "grown"} ${cls}`, "aria-hidden": "true" }, h("span", { style: `width:${pct(part / 2)}` }));
  return h("span", { class: `bar-of ${cls}`, "aria-hidden": "true" }, h("span", { style: `width:${pct(Math.max(0.005, part))}` }));
}

/** @param marks path → what SpaceKnife itself says (doubt.js) */
function panelView(c, p, reveal, marks) {
  const lines = linesOfPanel(p);
  const n = p.rows.length;
  const placesOf = (r) => r?.members?.map((m) => m.path) ?? [r?.path];
  const worst = (r) => placesOf(r).map((x) => marks.get(x)).filter(Boolean).sort((a, b) => (b.cleanup === "keep") - (a.cleanup === "keep") || !!b.what - !!a.what)[0];
  const marked = (r) => (r?.stand ? null : worst(r) ? sign(worst(r), true) : c.unsure && r?.members && r.count > r.members.length && sign({ cleanup: "unchecked" }, true));
  const some = p.rows.some((r) => r.on);
  // (one that stands out has the full colour, the others together the pale end)
  const colours = lines.map((l, i) => (!l.row ? "var(--rest)" : some ? (l.row.on ? "var(--accent)" : tint(0.25 * (1 - i / Math.max(1, n - 1)))) : l.row.id && p.axis !== "span" && Number.isNaN(Number(l.row.id)) ? `var(--class-${l.row.id}, var(--class-other))` : tint(p.axis === "span" ? i / Math.max(1, n - 1) : 1 - i / Math.max(1, n - 1))));
  const title = visible(p.title || c.title);
  const swatches = p.mark === "strip" ? colours : p.kinds ? lines.map((l) => (l.row ? ofKind(l.row.kind) : "var(--rest)")) : null;
  const shown = p.mark === "scatter" ? lines.slice(0, 12) : lines;
  const table = () =>
    rowsOf(shown.map((l) => ({ ...l, path: l.row?.path, scan: l.row?.scan ?? c.scan, note: l.row?.note ?? (l.row && whatIs(l.row, marks, c, reveal)), on: l.row?.on, after: [marked(l.row), say(l.row)], bar: ["bars", "waterfall"].includes(p.mark) && barOf(p, l.row) })), { title, change: p.measure === "change", share: lines.some((l) => l.share), colours: swatches, reveal });
  const numbers = () => h("details", { class: "numbers" }, h("summary", null, icon("right", 12), t("看数字")), table(), lines.length > shown.length && h("p", { class: "muted small" }, t("只列出最大的 {n} 个，图上有 {m} 个点。", { n: shown.length, m: lines.length })));
  const graphic = {
    strip: () => [h("div", { class: "strip", "aria-hidden": "true" }, lines.map((l, i) => h("span", { "data-i": i, class: l.row?.est ? "est" : null, "data-tip": tip(l.name, l.value, l.share), style: `flex:${l.row ? l.row.value : p.rest.value} 1 0;--ink:${colours[i]}` }))), table()],
    bars: () => table(),
    waterfall: () => table(),
    line: () => [overTime(p, lines), numbers()],
    area: () => [overTime(p, lines), numbers()],
    scatter: () => [dots(p, lines, reveal), numbers()],
    tree: () => [tree(p, lines, reveal), p.kinds && legend(p.kinds), lines.length > 8 ? numbers() : table()],
    heat: () => heat(p, lines, reveal, marked, title),
  }[p.mark];
  // (one panel alone: that stands in the caption)
  return h("section", { class: "panel" }, c.panels.length > 1 && h("div", { class: "head" }, h("span", { class: "strong" }, p.title ? title : ""), h("span", { class: "muted" }, wholeOf(p))), fromOf(p) && h("p", { class: "muted source" }, visible(fromOf(p))), graphic(), cutOf(p) && h("p", { class: "muted small" }, cutOf(p)));
}

/** What a row really is, beside the name the model gave it: of a group all that is in it, those with a
 *  mark first, then the largest. */
function whatIs(r, marks, c, reveal) {
  const words = trueOf(r);
  if (!words || !r.members || r.members.length < 2) return words;
  const first = (m) => (marks.has(m.path) ? 0 : 1);
  const all = [...r.members].sort((a, b) => first(a) - first(b) || b.value - a.value);
  return h(
    "details",
    { class: "members" },
    h("summary", { title: t("看里面有什么") }, h("span", null, visible(words)), icon("right", 12)),
    h("ul", null, all.map((m) => h("li", null, pathLink(m.path, t("在视图里定位"), () => reveal(m.path, r.scan ?? c.scan)), marks.has(m.path) && sign(marks.get(m.path), true), h("span", { class: "muted" }, ` ${size(m.value)}`))), r.count > all.length && h("li", { class: "muted" }, t("还有 {n} 项太多，没有列出来", { n: count(r.count - all.length) }))),
  );
}

/** The whole of a panel, in words; "" where a sum says nothing. */
function wholeOf(p) {
  if (p.total == null || ["scatter", "heat", "waterfall"].includes(p.mark) || (p.rows.length < 2 && !p.rest)) return "";
  return p.measure === "change" ? amount(p, p.total) : t("合计 {size}", { size: amount(p, p.total) });
}

/** @param reveal `(path, scan)`: shows an item in the view */
export function designView(c, reveal) {
  if (!sound(c)) return h("p", { class: "muted small" }, t("这张图存下来的内容不完整，画不出来。"));
  const marks = new Map((c.unsure ?? []).map((u) => [u.path, u]));
  const said = new Map((c.unsure ?? []).map((u) => [opinion(u), u]));
  const figure = h(
    "figure",
    { class: "chart design" },
    h("figcaption", null, h("span", { class: "strong" }, visible(c.title)), c.panels.length === 1 && h("span", { class: "muted" }, wholeOf(c.panels[0]))),
    h("div", { class: `panels ${c.panels.length > 1 ? "several" : ""}` }, c.panels.map((p) => panelView(c, p, reveal, marks))),
    h("p", { class: "muted made" }, madeBy(c)),
    [...said].map(([words, u]) => h("p", { class: "muted small unsure-note" }, sign(u), " ", words, t("。删之前自己看一眼。"))),
    c.unsure && partly(c) && h("p", { class: "muted small unsure-note" }, sign({ cleanup: "unchecked" }), " ", t("有的组里项太多，只核对了最大的一些。")),
  );
  for (const p of figure.querySelectorAll(".panel")) linkUp(p);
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
