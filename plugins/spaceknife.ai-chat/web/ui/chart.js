// Draws a chart (core/charts.js). The rows under it are its table: every name, size and share stands
// there as text, for the eye, the keyboard and a screen reader; the coloured parts only repeat them.

import { linesOf, titleOf, totalOf, unseenOf } from "../core/charts.js";
import { t } from "../core/i18n.js";
import { rowWith, traceOfChart } from "../core/trace.js";
import { designView } from "./design.js";
import { h, pathLink, visible } from "./dom.js";
import { traced } from "./trace.js";

const KNOWN = ["video", "image", "audio", "archive", "exec", "doc", "game", "code", "data", "other"];
/** One hue from strong (1) to pale (0): the largest first; ages the other way round, the older the
 *  stronger. The palest still stands out from the card, 2:1 in both themes. */
export const tint = (part) => `color-mix(in oklab, var(--accent) ${Math.round(46 + 54 * part)}%, var(--surface))`;
/** How long ago, over years: from the colour the map has for today to the one for more than a year. */
export const ofSpan = (k) => `color-mix(in oklab, var(--age-0) ${100 - 20 * k}%, var(--age-4))`;
function colour(c, line, i, n) {
  if (!line.row) return "var(--rest)";
  if (c.kind === "types") return `var(--class-${KNOWN.includes(line.row.id) ? line.row.id : "other"})`;
  if (c.kind === "age") return ofSpan(line.row.id);
  return tint(1 - i / Math.max(1, n - 1));
}

/** The rows as a table: one stop of the Tab key, the arrows go through them.
 *  @param lines `{ name, value, share, path?, scan?, note?, after?, bar?, on?, called?, row?, i? }`; `i`:
 *    which mark is its, when not the one of the same place; `called`: the name is no path
 *  @param o `title`; `change`, `share`: which columns there are; `colours`: a swatch for each row */
export function rowsOf(lines, { title, change, share, colours, reveal }) {
  const rows = lines.map((l, i) => {
    const go = l.path && (() => reveal(l.path, l.scan));
    return h(
      "div",
      { role: "row", "data-i": l.i ?? i, class: `${go ? "go" : ""} ${l.row ? "" : "rest"} ${l.on ? "strong" : ""}`, onclick: go && ((e) => !e.target.closest(".path, summary, .members") && !String(getSelection()) && go()) },
      h("span", { role: "rowheader", class: "of" }, colours && h("span", { class: "swatch", "aria-hidden": "true", style: `background:${colours[i]}` }), go ? pathLink(l.name, `${t("在视图里定位")}\n${visible(l.path)}`, go, { tabindex: "-1", ...(l.called && { class: "path called" }) }, false) : h("bdi", { class: "word" }, visible(l.name)), l.after),
      h("span", { role: "cell", class: "value" }, l.value),
      share && h("span", { role: "cell", class: "part" }, l.share),
      l.note && h("span", { role: "cell", class: "about" }, typeof l.note === "string" ? visible(l.note) : l.note),
      l.bar,
    );
  });
  const table = h("div", { role: "table", "aria-label": title, class: `rows ${share ? "" : "two"}` }, h("div", { role: "row", class: "sr-only" }, [t("名字"), change ? t("变化") : t("大小"), share && t("占比")].filter(Boolean).map((x) => h("span", { role: "columnheader" }, x))), rows);
  const stops = [...table.querySelectorAll(".path")];
  if (stops[0]) stops[0].tabIndex = 0;
  table.addEventListener("keydown", (e) => {
    const at = stops.indexOf(e.target);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: stops.length - 1 }[e.key];
    if (at < 0 || to === undefined) return;
    e.preventDefault();
    if (!stops[to]) return;
    stops[at].tabIndex = -1;
    stops[to].tabIndex = 0;
    stops[to].focus();
  });
  return table;
}

/** Pointing at a part shows its row, and the other way round. */
export function linkUp(figure) {
  const all = [...figure.querySelectorAll("[data-i]")];
  const show = (i) => {
    figure.classList.toggle("hot", i !== null);
    for (const e of all) e.classList.toggle("on", e.dataset.i === i);
  };
  const of = (e) => e.target.closest("[data-i]")?.dataset.i ?? null;
  figure.addEventListener("pointerover", (e) => show(of(e)));
  figure.addEventListener("pointerleave", () => show(null));
  figure.addEventListener("focusin", (e) => show(of(e)));
  figure.addEventListener("focusout", () => show(null));
}

/** @param reveal `(path, scan)`: shows an item in the view */
export function chartView(c, reveal) {
  if (c.kind === "design") return designView(c, reveal);
  const lines = linesOf(c);
  const strip = ["share", "types", "age"].includes(c.kind);
  const bytes = (l) => (l.row ? (c.kind === "changes" ? l.row.bytes - l.row.was : l.row.bytes) : c.rest.bytes);
  const most = Math.max(1, ...lines.filter((l) => l.row).map((l) => Math.abs(bytes(l))));
  const colours = lines.map((l, i) => colour(c, l, i, lines.length - (c.rest ? 1 : 0)));

  const parts = strip && lines.map((l, i) => bytes(l) > 0 && h("span", { "data-i": i, title: `${visible(l.name)}  ${l.value}  ${l.share}`, style: `flex:${bytes(l)} 1 0;--ink:${colours[i]}` }));
  const bar = (l) => {
    const part = Math.abs(bytes(l)) / most;
    if (strip || !l.row) return null;
    return c.kind === "changes"
      ? h("span", { class: `bar-of both ${bytes(l) < 0 ? "less" : "grown"}`, "aria-hidden": "true" }, h("span", { style: `width:${(50 * part).toFixed(2)}%` }))
      : h("span", { class: "bar-of", "aria-hidden": "true" }, h("span", { style: `width:${Math.max(0.5, 100 * part).toFixed(2)}%` }));
  };
  const title = visible(titleOf(c));
  const table = rowsOf(lines.map((l) => ({ ...l, path: l.row?.path, scan: c.scan, note: l.row?.note, bar: bar(l) })), { title, change: c.kind === "changes", share: c.kind !== "changes", colours: strip && colours, reveal });
  const figure = h("figure", { class: `chart ${c.kind}` }, h("figcaption", null, h("span", { class: "strong", title }, title), h("span", { class: "muted" }, totalOf(c))), parts && h("div", { class: "strip", "aria-hidden": "true" }, parts), table, unseenOf(c) && h("p", { class: "muted" }, visible(unseenOf(c))));
  linkUp(figure);
  const marks = [...figure.querySelectorAll("[data-i]")];
  for (const e of marks) traced(e, () => traceOfChart(c, lines[e.dataset.i]?.row));
  figure.pick = (path, scan) => {
    const at = path && scan === c.scan ? rowWith(lines.map((l) => l.row), path) : -1;
    for (const e of marks) e.classList.toggle("mine", e.dataset.i === String(at));
  };
  return figure;
}
