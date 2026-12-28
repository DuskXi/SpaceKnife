// Folders in folders, drawn (core/forms.js): as a flame graph, each level above the one it is in, or as a polar
// flame graph, in rings around the middle. Both are the program's own forms, made small.

import { h, visible } from "./dom.js";

const SVG = "http://www.w3.org/2000/svg";
const draw = (tag, props) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(props)) e.setAttribute(k, v);
  return e;
};
const pct = (n) => `${(100 * n).toFixed(3)}%`;

/** @param ink `(row)` → its colour; `tip(row)` what is said when one points at it; `go(row)` shows it on the map */
export function flameOf(p, { ink, tip, go, dim }) {
  const deep = Math.max(...p.rows.map((r) => r.level));
  return h(
    "div",
    { class: "plot plot-flame", "aria-hidden": "true", style: `height:${(deep + 1) * 25}px` },
    p.rows.map((r, i) => {
      const part = r.value / p.total;
      return h(
        "span",
        { class: `bar-in ${r.level ? "" : "root"} ${dim(r) ? "dim" : ""}`, "data-i": i, "data-tip": tip(r), onclick: () => go(r), style: `left:${pct(r.from)};width:${pct(part)};bottom:${r.level * 25}px;${r.level ? `--ink:${ink(r)}` : ""}` },
        part > 0.09 && h("bdi", null, visible(r.name)),
      );
    }),
  );
}

export function polarOf(p, { ink, tip, go, dim }) {
  const deep = Math.max(...p.rows.map((r) => r.level));
  const [middle, edge] = [26, 98];
  // (the first ring has the names, and more room for them)
  const ring = (edge - middle) / (deep + 0.7);
  const starts = (level) => middle + (level === 1 ? 0 : (level - 0.3) * ring);
  const wide1 = 1.7 * ring;
  const at = (turn, r) => `${(100 + r * Math.sin(2 * Math.PI * turn)).toFixed(2)},${(100 - r * Math.cos(2 * Math.PI * turn)).toFixed(2)}`;
  const svg = draw("svg", { viewBox: "0 0 200 200", "aria-hidden": "true" });
  const names = [];
  for (const [i, r] of p.rows.entries()) {
    const part = r.value / p.total;
    let e;
    if (!r.level) e = draw("circle", { cx: 100, cy: 100, r: middle - 2, class: "root" });
    else {
      const [a, b] = [r.from, r.from + Math.min(part, 0.9999)];
      const [from, to] = [starts(r.level), starts(r.level + 1) - 1];
      const wide = b - a > 0.5 ? 1 : 0;
      e = draw("path", { d: `M${at(a, from)} A${from},${from} 0 ${wide} 1 ${at(b, from)} L${at(b, to)} A${to},${to} 0 ${wide} 0 ${at(a, to)} Z`, class: `ring ${dim(r) ? "dim" : ""}` });
      e.style.fill = `color-mix(in oklab, ${ink(r)} 62%, var(--surface))`;
      // (a name where there is room for it, on the first ring)
      if (r.level === 1 && part > 0.1) {
        const turn = a + part / 2;
        const far = (from + to) / 2;
        names.push(h("bdi", { class: "on-ring", style: `max-width:${pct((0.92 * wide1) / 200)};left:${pct((100 + far * Math.sin(2 * Math.PI * turn)) / 200)};top:${pct((100 - far * Math.cos(2 * Math.PI * turn)) / 200)}` }, visible(r.name)));
      }
    }
    e.dataset.i = i;
    e.dataset.tip = tip(r);
    e.addEventListener("click", () => go(r));
    svg.append(e);
  }
  return h("div", { class: "plot plot-polar", "aria-hidden": "true" }, svg, names);
}
