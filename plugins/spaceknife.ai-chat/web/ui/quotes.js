// The items of the map that go with a question, as small tags: in the card where one writes, where they
// can be taken out again, and below the question once it is sent.

import { count, size, t } from "../core/i18n.js";
import { nameOf } from "../core/paths.js";
import { bytesOf } from "../core/quotes.js";
import { h, icon, visible } from "./dom.js";
import { traced } from "./trace.js";

/** More than this many stand behind one tag that says how many there are. */
const FEW = 3;

/** The items light up on the map while the mouse or the keyboard is on their tag. */
const pointing = (items, tag) => traced(tag, () => ({ scan_id: items[0].scan_id, paths: items.filter((q) => q.scan_id === items[0].scan_id).map((q) => q.path) }));

/** @param on `reveal(path, scan)`; `remove(item | null)`, null for all
 *         of them: only where they can still be taken out
 *  @param more `{ open, toggle }`: whether the list behind the one tag is open */
export function quoteTags(quotes, on, more) {
  const { items, total } = quotes;
  if (!items.length) return [];
  const tag = (q) => {
    const name = visible(nameOf(q.path));
    const show = () => on.reveal(q.path, q.scan_id);
    return pointing([q], h(
      "span",
      { class: "tag quote", role: "listitem" },
      h("button", { type: "button", class: "go", title: `${t("在视图里定位")}\n${visible(q.path)}`, onclick: show }, icon(q.kind === "file" ? "file" : "folder", 12), h("bdi", { class: "name", dir: "ltr" }, name), q.bytes != null && h("span", { class: "muted" }, size(q.bytes))),
      on.remove && h("button", { type: "button", title: t("不引用 {name}", { name }), "aria-label": t("不引用 {name}", { name }), onclick: () => on.remove(q) }, icon("close", 12)),
    ));
  };
  if (total <= FEW && items.length === total) return [h("div", { class: "quotes", role: "list", "aria-label": t("引用的项") }, items.map(tag))];
  const head = pointing(items, h(
    "span",
    { class: "tag quote" },
    h("button", { type: "button", class: "go", "aria-expanded": String(more.open), title: more.open ? t("收起来") : t("看看是哪几项"), onclick: more.toggle }, icon("target", 12), h("span", { class: "name" }, t("引用了 {n} 项", { n: count(total) })), h("span", { class: "muted" }, `${total > items.length ? "≥ " : ""}${size(bytesOf(quotes))}`), icon(more.open ? "down" : "right", 12)),
    on.remove && h("button", { type: "button", title: t("都不引用"), "aria-label": t("都不引用"), onclick: () => on.remove(null) }, icon("close", 12)),
  ));
  return [
    h("div", { class: "quotes" }, head),
    more.open && h("div", { class: "quotes all", role: "list", tabindex: "0", "aria-label": t("引用的项") }, items.map(tag), total > items.length && h("span", { class: "muted small" }, t("还有 {n} 项太多，没有列出来", { n: count(total - items.length) }))),
  ];
}
