// The rows of the three lists. `page` is what main.js gives them: what is ticked and open, what is in
// the Delete basket, and `reveal(path)`. The same rows are lines of a table where the page is wide and
// a few lines each where it is narrow (style.css).

import { byKind, DAY } from "../core/choose.js";
import { ago, date, size, t } from "../core/i18n.js";
import { NEEDS } from "../core/kinds.js";
import { nameOf, relative, way } from "../core/paths.js";
import { placeText, proofText, reasonText } from "../core/words.js";
import { bar, h, icon, pathButton, pathLine, visible } from "./dom.js";

const LINKS = { worktree: "git 工作树", linked: "git 工作树或子模块" };

/** The name of a kind without what stands in brackets. */
export const shortName = (kind) => t(kind.title).replace(/\s*[（(].*$/, "");

const tick = (path, name, page) => h("input", { type: "checkbox", "data-path": path, "aria-label": t("选中 {name}", { name: visible(name) }), disabled: page.inBasket(path), checked: page.selected.has(path), onchange: (e) => page.select([path], e.target.checked) });
const sizeCell = (bytes, largest) => h("span", { class: "size" }, size(bytes), largest && bar(bytes / largest));

/** "5 个月前", as soon as it is known, and what else there is to say about it. In a snapshot, how long ago
 *  that was tells nothing: there it is the day. */
export function whenCell(p, snapshot) {
  const when = (at) => (at > Date.now() + DAY ? t("日期在未来") : snapshot ? date(at) : ago(at));
  // (where the page is narrow there is no head above the column that says what it is)
  const cell = h("div", { class: "when" }, !p.alone && h("span", { class: "quiet narrow" }, t("源码上次改动")));
  const more = (text, at) => cell.append(h("span", { class: "quiet", title: at && date(at) }, text));
  if (p.changed === undefined) more(t("正在看…"));
  else if (p.changed === null) more(t("看不出来"));
  else {
    const own = when(p.changed);
    cell.append(h("span", { title: date(p.changed) }, own));
    if (p.alone) more(t("它自己上次写入"));
    if (p.made > p.changed && when(p.made) !== own) more(t("产物上次写入：{when}", { when: when(p.made) }), p.made);
    if (p.around > p.changed && when(p.around) !== own) more(t("仓库里别处：{when}", { when: when(p.around) }), p.around);
  }
  if (p.blind) more(t("有读不到的文件夹，不一定准"));
  return cell;
}

/** What a kind of folder is and what making it again costs, once for all folders of the kind. */
const facts = (kind, open) =>
  h("details", { class: "facts", open }, h("summary", null, t(kind.title), h("span", { class: "tag" }, t(NEEDS[kind.need]))),
    h("dl", null, [["它是", kind.what], ["怎么重新生成", kind.redo], ["会丢什么", kind.lost], ["大小", kind.size]].filter((x) => x[1]).map(([k, v]) => h("div", null, h("dt", null, t(k)), h("dd", null, t(v))))));

/** Marks for where folders are, each once, and what that means when they are deleted. */
const placesOf = (items) => [...new Map(items.map((i) => placeText(i.place)).filter(Boolean)).entries()];
const placeTags = (items) => placesOf(items).map(([word]) => h("span", { class: "tag" }, icon("cloud", 12), word));
const placeNotes = (items) => placesOf(items).map(([, sentence]) => h("p", { class: "warn" }, sentence));

const notes = (item) => item.notes.map((n) => h("p", { class: "warn" }, reasonText(n)));

function folderRow(item, project, page) {
  const name = item.path === project ? nameOf(item.path) : relative(item.path, project);
  return h("li", { class: "folder" },
    tick(item.path, name, page),
    h("div", { class: "what" }, pathButton(name, t("在视图里定位"), () => page.reveal(item.path)), h("span", { class: "quiet" }, page.inBasket(item.path) ? t("已经在删除篮里") : proofText(item.proof)), notes(item)),
    sizeCell(item.size));
}

export function projectRow({ project: p, items, size: sum }, largest, page) {
  const free = items.map((i) => i.path).filter((path) => !page.inBasket(path));
  const kinds = byKind(items);
  const reveal = () => page.reveal(p.path);
  const inside = h("div", { class: "inside" });
  const show = () => {
    const open = page.open.has(p.path);
    head.setAttribute("aria-expanded", String(open));
    inside.hidden = !open;
    // (made when first opened: there can be thousands)
    if (open && !inside.firstChild) inside.append(pathButton(p.path, t("在视图里定位"), reveal, { class: "path narrow" }), ...placeNotes(items), h("ul", null, items.map((i) => folderRow(i, p.path, page))), ...kinds.map(([kind]) => facts(kind, page.wide())));
  };
  const head = h("button", { type: "button", class: "head", onclick: () => (page.open.has(p.path) ? page.open.delete(p.path) : page.open.add(p.path), show()) }, icon("right"), h("span", { class: "name" }, visible(p.name)));
  const row = h("li", { class: "project" },
    h("input", { type: "checkbox", "data-all": true, disabled: !free.length, "aria-label": t("选中 {name} 里的全部 {n} 项", { name: visible(p.name), n: items.length }), onchange: (e) => page.select(free, e.target.checked) }),
    h("div", { class: "title" }, h("div", { class: "line" }, head, p.link && h("span", { class: "tag" }, t(LINKS[p.link])), p.alone && h("span", { class: "tag" }, t("不在项目里")), placeTags(items)), pathLine(p.path, t("在视图里定位"), reveal)),
    h("ul", { class: "kinds" }, kinds.map(([kind, bytes]) => h("li", null, h("span", { class: "text", title: t(kind.title) }, shortName(kind)), kinds.length > 1 && h("span", { class: "number" }, size(bytes))))),
    whenCell(p, page.snapshot()),
    sizeCell(sum, largest),
    inside);
  show();
  return Object.assign(row, { all: row.querySelector("[data-all]"), paths: free, items, project: p });
}

export function unsureRow(item, largest, page) {
  const name = item.project && item.project !== item.path ? `${nameOf(item.project)}/${way(item.path, item.project)}` : nameOf(item.path);
  return h("li", { class: "doubt" },
    tick(item.path, name, page),
    h("div", { class: "title" }, h("div", { class: "line" }, h("strong", null, visible(name)), placeTags([item])), pathLine(item.path, t("在视图里定位"), () => page.reveal(item.path))),
    h("div", { class: "why" }, h("p", null, reasonText(item.doubt)), placeNotes([item]), page.inBasket(item.path) && h("p", { class: "quiet" }, t("已经在删除篮里")), item.kind && [notes(item), !item.lacks && facts(item.kind, false)]),
    sizeCell(item.size, largest));
}

export function cacheRow({ path, size: bytes, cache }, largest, page) {
  const command = (text) => {
    const all = () => getSelection().selectAllChildren(code);
    const code = h("code", { tabindex: "0", title: t("点一下选中，再按 Ctrl+C 复制"), onclick: all, onfocus: all }, text);
    return h("li", null, code);
  };
  return h("li", { class: "cache" },
    h("div", { class: "title" }, h("strong", null, t(cache.title)), pathLine(path, t("在视图里定位"), () => page.reveal(path))),
    h("div", { class: "why" }, h("p", null, t(cache.text)), cache.commands.length > 0 && h("ul", { class: "commands" }, cache.commands.map(command))),
    sizeCell(bytes, largest));
}
