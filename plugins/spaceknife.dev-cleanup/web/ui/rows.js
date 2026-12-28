// The rows of the three lists. `page` is what main.js gives them: what is ticked and open, what is in
// the Delete basket, and what can be done. The same rows are lines of a table where the page is wide and
// a few lines each where it is narrow (style.css).

import { byKind } from "../core/choose.js";
import { size, t } from "../core/i18n.js";
import { nameOf, way } from "../core/paths.js";
import { reasonText } from "../core/words.js";
import { bar, commandLine, h, icon, pathLine, visible } from "./dom.js";
import { factsOf, insideOf, LINKS, notesOf, placeNotes, placeTags, shortName, tick, whenCell } from "./detail.js";

/** Which of some folders are in the Delete basket: a row says so, and is made again when it changes. */
export const marksOf = (items, page) => items.map((i) => Number(page.inBasket(i.path))).join("");

const sizeCell = (bytes) => h("span", { class: "size" }, size(bytes), bar(bytes));

export function projectRow({ project: p, items, size: sum }, page) {
  const free = items.map((i) => i.path).filter((path) => !page.inBasket(path));
  const kinds = byKind(items);
  const reveal = () => page.reveal(p.path);
  const inside = h("div", { class: "inside" });
  // where there is room beside the list, what is in a project stands there (main.js)
  const show = () => {
    const open = !page.roomy() && page.open.has(p.path);
    if (page.roomy()) head.setAttribute("aria-current", String(page.current() === p));
    else head.setAttribute("aria-expanded", String(open));
    inside.hidden = !open;
    // (made when first opened: there can be thousands)
    if (open && !inside.firstChild) inside.append(...insideOf(p, items, page));
  };
  const toggle = () => {
    if (page.roomy()) return page.show(p);
    page.open.has(p.path) ? page.open.delete(p.path) : page.open.add(p.path);
    show();
  };
  const head = h("button", { type: "button", class: "head", "data-key": `head/${p.path}`, onclick: toggle, onkeydown: (e) => step(e, row) }, icon("right"), h("span", { class: "name" }, visible(p.name)));
  const row = h("li", { class: "project", onclick: (e) => page.roomy() && !e.target.closest("button, input") && !String(getSelection()) && toggle() },
    h("input", { type: "checkbox", "data-all": true, "data-key": `all/${p.path}`, disabled: !free.length, "aria-label": t("选中 {name} 里的全部 {n} 项", { name: visible(p.name), n: items.length }), onchange: (e) => page.select(free, e.target.checked) }),
    h("div", { class: "title" }, h("div", { class: "line" }, head, p.link && h("span", { class: "tag" }, t(LINKS[p.link])), p.alone && h("span", { class: "tag" }, t("不在项目里")), placeTags(items)), pathLine(p.path, t("在视图里定位"), reveal)),
    h("ul", { class: "kinds" }, kinds.map(([kind, bytes]) => h("li", null, h("span", { class: "text", title: t(kind.title) }, shortName(kind)), kinds.length > 1 && h("span", { class: "number" }, size(bytes))))),
    whenCell(p, page.snapshot()),
    sizeCell(sum),
    inside);
  show();
  Object.assign(row, { all: row.querySelector("[data-all]"), paths: free, items, project: p, marks: marksOf(items, page), show, redate() {
    row.querySelector(":scope > .when").replaceWith(whenCell(p, page.snapshot()));
    inside.querySelector("dl.about")?.redate();
  } });
  page.watch(row);
  return row;
}

/** The arrows go from project to project. */
function step(e, row) {
  const to = { ArrowDown: row.nextElementSibling, ArrowUp: row.previousElementSibling }[e.key]?.querySelector(".head");
  if (!to) return;
  e.preventDefault();
  to.focus();
}

export function unsureRow(item, page) {
  const name = item.project && item.project !== item.path ? `${nameOf(item.project)}/${way(item.path, item.project)}` : nameOf(item.path);
  const row = h("li", { class: "doubt" },
    tick(item.path, name, page),
    h("div", { class: "title" }, h("div", { class: "line" }, h("strong", null, visible(name)), placeTags([item])), pathLine(item.path, t("在视图里定位"), () => page.reveal(item.path))),
    h("div", { class: "why" }, h("p", null, reasonText(item.doubt)), placeNotes([item]), page.inBasket(item.path) && h("p", { class: "quiet" }, t("已经在删除篮里")), item.kind && [notesOf(item), !item.lacks && factsOf(item.kind, false)]),
    sizeCell(item.size));
  return Object.assign(row, { items: [item], marks: marksOf([item], page) });
}

export function cacheRow({ path, size: bytes, cache }, page) {
  return h("li", { class: "cache" },
    h("div", { class: "title" }, h("strong", null, t(cache.title)), pathLine(path, t("在视图里定位"), () => page.reveal(path))),
    h("div", { class: "why" }, h("p", null, t(cache.text)), cache.commands.length > 0 && h("ul", { class: "commands" }, cache.commands.map((c) => h("li", null, commandLine(c))))),
    sizeCell(bytes));
}
