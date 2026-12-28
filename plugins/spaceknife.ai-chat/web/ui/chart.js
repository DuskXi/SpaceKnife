// Draws a chart (core/charts.js). The rows under it are its table: every name, size and share stands
// there as text, for the eye, the keyboard and a screen reader; the coloured parts only repeat them.

import { linesOf, titleOf, totalOf } from "../core/charts.js";
import { t } from "../core/i18n.js";
import { h, pathLink, visible } from "./dom.js";

const KNOWN = ["video", "image", "audio", "archive", "exec", "doc", "game", "code", "data", "other"];
/** One hue from strong (1) to pale (0): the largest first; ages the other way round, the older the
 *  stronger. The palest still stands out from the card, 2:1 in both themes. */
const mix = (part) => `color-mix(in oklab, var(--accent) ${Math.round(46 + 54 * part)}%, var(--surface))`;
function colour(c, line, i, n) {
  if (!line.row) return "var(--rest)";
  if (c.kind === "types") return `var(--class-${KNOWN.includes(line.row.id) ? line.row.id : "other"})`;
  if (c.kind === "age") return mix(i / Math.max(1, n - 1));
  return mix(1 - i / Math.max(1, n - 1));
}

/** @param reveal `(path, scan)`: shows an item in the view */
export function chartView(c, reveal) {
  const lines = linesOf(c);
  const strip = ["share", "types", "age"].includes(c.kind);
  const bytes = (l) => (l.row ? (c.kind === "changes" ? l.row.bytes - l.row.was : l.row.bytes) : c.rest.bytes);
  const most = Math.max(1, ...lines.filter((l) => l.row).map((l) => Math.abs(bytes(l))));
  const colours = lines.map((l, i) => colour(c, l, i, lines.length - (c.rest ? 1 : 0)));

  const parts = strip && lines.map((l, i) => bytes(l) > 0 && h("span", { "data-i": i, title: `${visible(l.name)}  ${l.value}  ${l.share}`, style: `flex:${bytes(l)} 1 0;background:${colours[i]}` }));
  const rows = lines.map((l, i) => {
    const go = l.row?.path && (() => reveal(l.row.path, c.scan));
    const part = Math.abs(bytes(l)) / most;
    const bar =
      !strip &&
      l.row &&
      (c.kind === "changes"
        ? h("span", { class: `bar-of both ${bytes(l) < 0 ? "less" : "grown"}`, "aria-hidden": "true" }, h("span", { style: `width:${(50 * part).toFixed(2)}%` }))
        : h("span", { class: "bar-of", "aria-hidden": "true" }, h("span", { style: `width:${Math.max(0.5, 100 * part).toFixed(2)}%` })));
    return h(
      "div",
      { role: "row", "data-i": i, class: `${go ? "go" : ""} ${l.row ? "" : "rest"}`, onclick: go && ((e) => !e.target.closest(".path") && !String(getSelection()) && go()) },
      h("span", { role: "rowheader", class: "of" }, strip && h("span", { class: "swatch", "aria-hidden": "true", style: `background:${colours[i]}` }), go ? pathLink(l.name, `${t("在视图里定位")}\n${visible(l.row.path)}`, go, { tabindex: "-1" }, false) : h("bdi", { class: "word" }, visible(l.name))),
      h("span", { role: "cell", class: "value" }, l.value),
      c.kind !== "changes" && h("span", { role: "cell", class: "part" }, l.share),
      l.row?.note && h("span", { role: "cell", class: "about" }, visible(l.row.note)),
      bar,
    );
  });
  const title = visible(titleOf(c));
  const table = h("div", { role: "table", "aria-label": title, class: "rows" }, h("div", { role: "row", class: "sr-only" }, [t("名字"), c.kind === "changes" ? t("变化") : t("大小"), c.kind !== "changes" && t("占比")].filter(Boolean).map((x) => h("span", { role: "columnheader" }, x))), rows);
  const figure = h("figure", { class: `chart ${c.kind}` }, h("figcaption", null, h("span", { class: "strong", title }, title), h("span", { class: "muted" }, totalOf(c))), parts && h("div", { class: "strip", "aria-hidden": "true" }, parts), table);

  // one stop of the Tab key, the arrows go through the rows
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
  // pointing at a part shows its row, and the other way round
  const all = [...figure.querySelectorAll("[data-i]")];
  const show = (i) => {
    figure.classList.toggle("hot", i !== null);
    for (const e of all) e.classList.toggle("on", e.dataset.i === i);
  };
  figure.addEventListener("pointerover", (e) => show(e.target.closest("[data-i]")?.dataset.i ?? null));
  figure.addEventListener("pointerleave", () => show(null));
  table.addEventListener("focusin", (e) => show(e.target.closest("[data-i]")?.dataset.i ?? null));
  table.addEventListener("focusout", () => show(null));
  return figure;
}
