// Elements, made without ever reading HTML: every text is a text, whoever wrote it.

import { t } from "../core/i18n.js";
import { visible } from "../core/words.js";
export { visible };

/** `h("button", { class: "x", onclick: f, disabled: true }, "text", child, …)` */
export function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked") e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  return fill(e, ...kids);
}

const there = (kids) => kids.flat(Infinity).filter((k) => k != null && k !== false && k !== "");
/** Puts `kids` in the place of what is in an element. */
export const fill = (e, ...kids) => (e.replaceChildren(...there(kids)), e);

/** Does something that may make parts of an element anew: the keyboard stays where it was, on what has the same
 *  `data-key` as before. */
export function keepFocus(e, work) {
  const was = e.contains(document.activeElement) && document.activeElement;
  const key = was && was.dataset.key;
  work();
  if (key && !(was.isConnected && document.activeElement === was)) [...e.querySelectorAll("[data-key]")].find((x) => x.dataset.key === key && x.getClientRects().length)?.focus({ preventScroll: true });
}

/** fill() for what is made anew while somebody may be using it. */
export const refill = (e, ...kids) => (keepFocus(e, () => fill(e, ...kids)), e);

/** Makes `kids` the children of an element without touching those that are in their place already. */
export const arrange = (e, kids) =>
  keepFocus(e, () => {
    let next = e.firstChild;
    for (const kid of there(kids)) {
      if (kid === next) next = next.nextSibling;
      else e.insertBefore(kid, next);
    }
    while (next) {
      const gone = next;
      next = next.nextSibling;
      gone.remove();
    }
  });

const PATHS = {
  refresh: "M13 8a5 5 0 1 1-1.5-3.55M13 2.5V5h-2.5",
  save: "M8 2.5v8M5 7.5l3 3 3-3M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2",
  right: "m6 4 4 4-4 4",
  down: "M8 3.5v9M4.5 9 8 12.5 11.5 9",
  close: "m4 4 8 8M12 4l-8 8",
  cloud: "M4.75 12.5a3 3 0 0 1-.4-5.97 4 4 0 0 1 7.7.97 2.5 2.5 0 0 1-.3 5z",
  basket: "M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 8.2a1 1 0 0 0 1 .8h4.6a1 1 0 0 0 1-.8l.7-8.2",
  code: "M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4",
  check: "m3.5 8.5 3 3 6-7",
  chart: "M2.5 13.5h11M4.5 11V7.5M8 11V3M11.5 11V6",
};
export function icon(name, side = 16) {
  const NS = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ width: side, height: side, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) s.setAttribute(k, v);
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", PATHS[name]);
  s.append(p);
  return s;
}

/** A button with a picture only; its name is what it does. Where the page is wide it has a word too. */
export const iconButton = (name, label, onclick, props, word) => h("button", { type: "button", class: "icon-btn", title: label, "aria-label": label, onclick, ...props }, icon(name), word && h("span", { class: "word" }, word));

/** A path that is shown in the view on a click; its lines break after a separator first. */
export const pathButton = (text, title, onclick, props) =>
  h("button", { type: "button", class: "path", title, onclick, ...props }, visible(text).split(/(?<=[\\/])/).flatMap((x, i) => (i ? [h("wbr"), x] : [x])));

/** The same on one line, which shows its end. */
export const pathLine = (text, title, onclick) => h("button", { type: "button", class: "path one-line", title: `${visible(text)}\n${title}`, onclick }, h("bdi", null, visible(text)));

/** How large something is beside the largest: a thin bar under a number that says it. The largest stands
 *  above, in the list's `--most` (style.css). */
export const bar = (n, colour) => {
  const b = h("span", { class: "bar", "aria-hidden": "true" }, h("span"));
  b.firstChild.style.setProperty("--n", String(n));
  if (colour) b.firstChild.style.background = colour;
  return b;
};

/** A command to be copied: a click or the focus selects all of it, the rest is up to Ctrl+C. */
export function commandLine(text) {
  const all = () => getSelection().selectAllChildren(code);
  const code = h("code", { tabindex: "0", title: t("点一下选中，再按 Ctrl+C 复制"), onclick: all, onfocus: all }, text);
  return code;
}

/** One of several: a drop-down list where the page is narrow, a list of buttons where it is wide
 *  (style.css shows one of them). `options`: [value, text, and for a bar: bytes, how they are written, a
 *  colour]… */
export function pick(label, options, value, onpick, className = "") {
  const buttons = options.map(([v, text, n, number, colour]) => h("button", { type: "button", "data-key": `${label}/${v}`, "aria-pressed": String(v === value), onclick: () => take(v) }, h("span", { class: "text" }, text), number && h("span", { class: "number" }, number), n != null && bar(n, colour)));
  const list = h("select", { "aria-label": label, onchange: () => take(options[list.selectedIndex][0]) }, options.map(([v, text]) => h("option", { value: v ?? "", selected: v === value }, text)));
  const take = (v) => {
    list.selectedIndex = options.findIndex((o) => o[0] === v);
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i][0] === v)));
    onpick(v);
  };
  return h("div", { class: `pick ${className}` }, h("span", { class: "label" }, label), list, h("div", { class: "options", role: "group", "aria-label": label }, buttons));
}
