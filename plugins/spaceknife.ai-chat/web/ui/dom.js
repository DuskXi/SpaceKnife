// Elements, made without ever reading HTML: every text is a text, whoever wrote it.

/** `h("button", { class: "x", onclick: f, disabled: true }, "text", child, …)` */
export function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked") e[k] = v;
    else if (k === "style") e.style.cssText = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...flat(kids));
  return e;
}

const flat = (kids) => kids.flat(Infinity).filter((k) => k != null && k !== false && k !== "");

/** Puts `kids` in the place of what is in an element. */
export const fill = (e, ...kids) => (e.replaceChildren(...flat(kids)), e);

/** As [fill], with elements only: those that stay are not taken out for it. A button that is, or that another just like
 *  it is put in the place of, while somebody presses it, never hears of the click. */
export function stay(e, kids) {
  for (const c of [...e.childNodes]) if (!kids.includes(c)) c.remove();
  kids.forEach((k, i) => k !== e.childNodes[i] && e.insertBefore(k, e.childNodes[i] ?? null));
}

const made = new WeakMap();
/** As [fill], but only when it is to say something else than the last time (`key`). */
export function refill(e, key, make) {
  if (made.get(e) === key) return;
  made.set(e, key);
  fill(e, make());
}

const PATHS = {
  plus: "M8 3.5v9M3.5 8h9",
  close: "m4 4 8 8M12 4l-8 8",
  stop: "M5.25 4h5.5A1.25 1.25 0 0 1 12 5.25v5.5A1.25 1.25 0 0 1 10.75 12h-5.5A1.25 1.25 0 0 1 4 10.75v-5.5A1.25 1.25 0 0 1 5.25 4z",
  settings: "M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6M11.5 4.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0M7.5 11.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0",
  history: "M13.75 8a5.75 5.75 0 1 1-11.5 0 5.75 5.75 0 0 1 11.5 0M8 5v3l2 1.5",
  refresh: "M13 8a5 5 0 1 1-1.5-3.55M13 2.5V5h-2.5",
  search: "M11.25 7a4.25 4.25 0 1 1-8.5 0 4.25 4.25 0 0 1 8.5 0m-1 3.25 3 3",
  right: "m6 4 4 4-4 4",
  back: "M10 3.5 5.5 8l4.5 4.5",
  warning: "M8 2 14.5 13.5h-13zM8 6.5v3M8 11.5h.01",
  basket: "M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 8.2a1 1 0 0 0 1 .8h4.6a1 1 0 0 0 1-.8l.7-8.2",
  check: "m3.5 8.5 3 3 6-7",
  folder: "M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z",
  file: "M4 2.5h5l3 3V13a.5.5 0 0 1-.5.5h-7.5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5zM9 2.5v3h3",
  send: "M8 13V3M3.75 7.25 8 3l4.25 4.25",
  edit: "m10.5 3 2.5 2.5-7 7H3.5V10zM9 4.5 11.5 7",
  save: "M8 2.5v8M5 7.5l3 3 3-3M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2",
  bin: "M3 4.5h10M6.5 4.5V3h3v1.5M4.25 4.5l.6 8a1 1 0 0 0 1 1h4.3a1 1 0 0 0 1-1l.6-8",
  chart: "M3 13V8.5M8 13V3M13 13V6",
  down: "m4.5 6.5 3.5 3.5 3.5-3.5",
  target: "M8 2v2.5M8 11.5V14M2 8h2.5M11.5 8H14M11.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0",
  drive: "M2.5 9.5h11M3.8 4h8.4l1.3 5.5V12a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9.5zM11 11.25h.01",
  thought: "M8 2a4.25 4.25 0 0 0-2.5 7.7c.5.4.75.8.75 1.3h3.5c0-.5.25-.9.75-1.3A4.25 4.25 0 0 0 8 2M6.5 13.5h3",
};

/** An element of a drawing. */
function draw(tag, props, ...kids) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(props)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
}

export const icon = (name, size = 16) => draw("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" }, draw("path", { d: PATHS[name] }));

/** A small ring, filled as far as `part` (0 to 1). */
export function ring(part) {
  const all = 2 * Math.PI * 6;
  const round = (cls, more) => draw("circle", { class: cls, cx: 8, cy: 8, r: 6, ...more });
  return draw("svg", { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", "stroke-width": 2.5, "aria-hidden": "true", class: "ring" }, round("track", {}), part > 0 ? round("part", { "stroke-dasharray": `${Math.max(1, part * all)} ${all}`, "stroke-linecap": "round", transform: "rotate(-90 8 8)" }) : "");
}

/** A button with a picture only; its name is what it does. */
export const iconButton = (name, label, onclick, props) => h("button", { type: "button", class: "icon-btn", title: label, "aria-label": label, onclick, ...props }, icon(name));

/** A name as it can be shown: what nobody sees, or turns the letters around it, written out
 *  (`\u{202e}`). Otherwise one file can look like another. (Joiners stay: emoji are made with them.) */
export const visible = (name) => name.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

/** A longer text, in which only what turns the letters around it is written out: an answer may quote a
 *  name that does. */
export const straight = (text) => text.replace(/[\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

/** A path that is shown in the view on a click. Not a `<button>`: that can't run on over the ends of
 *  lines like the words around it. Lines break after a separator first; `wrap` false: one line that
 *  shows its end. */
export function pathLink(path, title, onclick, props, wrap = true) {
  const go = (e) => {
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    // (words of it that were just selected, to copy them, are no click)
    if (e.type === "keydown" || !String(getSelection())) onclick();
  };
  const parts = !wrap ? h("bdi", { dir: "ltr" }, visible(path)) : visible(path).split(/(?<=[\\/])/).flatMap((x, i) => (i ? [h("wbr"), x] : [x]));
  return h("span", { class: "path", role: "button", tabindex: "0", title, onclick: go, onkeydown: go, ...props }, parts);
}

/** A button that asks once more before it does something that can't be undone. */
export function sureButton(label, ask, run) {
  const box = h("span", { class: "sure" });
  const start = () => h("button", { type: "button", class: "ghost", onclick: open }, label);
  const open = () => {
    const no = h("button", { type: "button", class: "ghost", onclick: close }, ask.no);
    fill(box, h("span", { class: "sure-text" }, ask.text), h("button", { type: "button", class: "ghost danger", onclick: () => (close(), run()) }, ask.yes), no);
    no.focus();
  };
  const close = () => {
    fill(box, start());
    box.firstChild.focus();
  };
  fill(box, start());
  return box;
}
