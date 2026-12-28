// What there is to say about one project: in its row, unfolded, where the page is narrow, and beside the
// list where there is room. What takes more questions (core/about.js) is put in when the answers are here:
// never above something to click, which would move away from under the pointer.

import { byKind, DAY } from "../core/choose.js";
import { ago, date, size, t } from "../core/i18n.js";
import { NEEDS } from "../core/kinds.js";
import { nameOf, relative } from "../core/paths.js";
import { placeText, proofText, reasonText } from "../core/words.js";
import { commandLine, fill, h, icon, pathButton, visible } from "./dom.js";

export const LINKS = { worktree: "git 工作树", linked: "git 工作树或子模块" };

/** The name of a kind without what stands in brackets. */
export const shortName = (kind) => t(kind.title).replace(/\s*[（(].*$/, "");

export const tick = (path, name, page) => h("input", { type: "checkbox", "data-path": path, "data-key": `tick/${path}`, "aria-label": t("选中 {name}", { name: visible(name) }), disabled: page.inBasket(path), checked: page.selected.has(path), onchange: (e) => page.select([path], e.target.checked) });

const when = (at, snapshot) => (at > Date.now() + DAY ? t("日期在未来") : snapshot ? date(at) : ago(at));

/** "5 个月前", as soon as it is known, and what else there is to say about it. In a snapshot, how long ago
 *  that was tells nothing: there it is the day. */
export function whenCell(p, snapshot) {
  // (where the page is narrow there is no head above the column that says what it is)
  const cell = h("div", { class: "when" }, !p.alone && h("span", { class: "quiet narrow" }, t("源码上次改动")));
  const more = (text, at) => cell.append(h("span", { class: "quiet", title: at && date(at) }, text));
  if (p.changed === undefined) more(t("正在看…"));
  else if (p.changed === null) {
    more(t("看不出来"));
    if (p.last) more(t("最近一次写入：{when}", { when: when(p.last, snapshot) }), p.last);
  }
  else {
    const own = when(p.changed, snapshot);
    cell.append(h("span", { title: date(p.changed) }, own));
    if (p.alone) more(t("它自己上次写入"));
    if (p.made > p.changed && when(p.made, snapshot) !== own) more(t("产物上次写入：{when}", { when: when(p.made, snapshot) }), p.made);
    if (p.around > p.changed && when(p.around, snapshot) !== own) more(t("仓库里别处：{when}", { when: when(p.around, snapshot) }), p.around);
  }
  if (p.blind) more(t("有读不到的文件夹，不一定准"));
  return cell;
}

/** What a kind of folder is and what making it again costs, once for all folders of the kind. */
export const factsOf = (kind, open, props) =>
  h("details", { class: "facts", open, ...props }, h("summary", null, t(kind.title), h("span", { class: "tag" }, t(NEEDS[kind.need]))),
    h("dl", null, [["它是", kind.what], ["怎么重新生成", kind.redo], ["会丢什么", kind.lost], ["大小", kind.size]].filter((x) => x[1]).map(([k, v]) => h("div", { class: v === kind.redo && "redo" }, h("dt", null, t(k)), h("dd", null, t(v))))));

/** Marks for where folders are, each once, and what that means when they are deleted. */
const placesOf = (items) => [...new Map(items.map((i) => placeText(i.place)).filter(Boolean)).entries()];
export const placeTags = (items) => placesOf(items).map(([word]) => h("span", { class: "tag" }, icon("cloud", 12), word));
export const placeNotes = (items) => placesOf(items).map(([, sentence]) => h("p", { class: "warn" }, sentence));
export const notesOf = (item) => item.notes.map((n) => h("p", { class: "warn" }, reasonText(n)));

const chips = (names) => h("ul", { class: "chips" }, names.map((n) => h("li", null, n)));

function folderRow(item, project, page) {
  const name = item.path === project ? nameOf(item.path) : relative(item.path, project);
  const more = h("p", { class: "quiet more-of" }); // (one line, kept free from the start)
  const row = h("li", { class: "folder" },
    tick(item.path, name, page),
    h("div", { class: "what" }, pathButton(name, t("在视图里定位"), () => page.reveal(item.path)), h("span", { class: "quiet" }, page.inBasket(item.path) ? t("已经在删除篮里") : proofText(item.proof)), more, notesOf(item)),
    h("span", { class: "size" }, size(item.size)));
  /** What is known of this folder (about.js). */
  row.tell = (facts) => {
    const known = [facts.python && `Python ${facts.python}`, facts.generator && t("给 {name} 生成的", { name: facts.generator }), ...(facts.targets ?? [])].filter(Boolean);
    const largest = facts.largest.map((x) => `${visible(x.name)} ${size(x.size)}`).join(t("、"));
    fill(more, known.map((x) => h("span", { class: "tag" }, x)), largest && t("最大的几样：{names}", { names: largest }));
    more.title = more.textContent;
  };
  row.path = item.path;
  return row;
}

/** How a folder is made again, in commands, and what says so. */
function redoView({ tool, by, where, commands }, project, page) {
  return h("div", { class: "commands" },
    h("p", { class: "quiet" }, by ? t("看到 {by}，用的是 {tool}。", { by: visible(by), tool }) : t("用的是 {tool}。", { tool }), " ", where === project ? t("在项目文件夹里运行：") : [t("在这个文件夹里运行："), " ", pathButton(where, t("在视图里定位"), () => page.reveal(where))]),
    commands.map(commandLine));
}

/** The parts a project's size is made of, as a bar and in words. */
function partsView({ made, doubtful, history, rest }) {
  const parts = [["made", made, "一般能重新生成的"], ["doubtful", doubtful, "拿不准的"], ["history", history, "版本库"], ["rest", rest, "其余的（源码、数据等）"]].filter((x) => x[1] > 0);
  return h("div", { class: "parts" },
    h("div", { class: "strip", "aria-hidden": "true" }, parts.map(([id, n]) => h("span", { class: id, style: `flex:${n} 1 0` }))),
    h("ul", null, parts.map(([id, n, name]) => h("li", null, h("span", { class: `swatch ${id}`, "aria-hidden": "true" }), t(name), h("strong", null, size(n))))));
}

/** The body of a project's details. */
export function insideOf(p, items, page) {
  const folders = items.map((i) => folderRow(i, p.path, page));
  const parts = h("div");
  const line = (name, ...what) => h("div", null, h("dt", null, name), h("dd", null, ...what));
  const facts = h("dl", { class: "about" });
  let dates = [];
  /** The dates come first, whenever they are known. */
  facts.redate = () => {
    for (const e of dates) e.remove();
    const file = p.file && !p.alone && h("div", null, pathButton(relative(p.file, p.path), t("在视图里定位"), () => page.reveal(p.file)));
    dates = !p.changed ? [] : [
      line(p.alone ? t("上次写入") : t("源码上次改动"), `${date(p.changed)} `, !page.snapshot() && h("span", { class: "quiet" }, when(p.changed)), file),
      p.made > p.changed && line(t("产物上次写入"), date(p.made)),
      p.around > p.changed && line(t("仓库里别处上次写入"), date(p.around)),
    ].filter(Boolean);
    facts.prepend(...dates);
  };
  facts.redate();
  const costs = byKind(items).map(([kind]) => {
    // what the user folded or unfolded stays so, also when this is made again
    const key = `${p.path}\n${kind.id}`;
    return Object.assign(factsOf(kind, page.unfolded.get(key) ?? page.wide(), { ontoggle: (e) => page.unfolded.set(key, e.target.open) }), { kind });
  });

  // (only added to what is there: somebody may be reading it)
  const tell = (about) => {
    if (!p.alone) {
      facts.append(...[
        line(t("版本库"), !about.control ? t("没有看到") : p.link ? t(LINKS[p.link]) : p.repository === p.path ? about.control : [t("{control}，仓库在上面：", { control: about.control }), " ", pathButton(p.repository, t("在视图里定位"), () => page.reveal(p.repository))]),
        (about.locked || about.lists.length > 0) && line(t("依赖清单、工程文件"), about.lists.length ? chips(about.lists.map(visible)) : t("没有看到")),
        (about.locked || about.exact.length > 0) && line(t("锁定版本的文件"), about.exact.length ? chips(about.exact.map((x) => visible(x.name))) : t("没有看到：重新生成时，装到的依赖版本可能和现在不一样。")),
      ].filter(Boolean));
      if (about.parts) fill(parts, partsView(about.parts));
    }
    for (const box of costs) {
      const redos = items.filter((i) => i.kind === box.kind).map((i) => about.folders.get(i.path)?.redo).filter((r) => r?.commands.length);
      const once = new Map(redos.map((r) => [r.where + r.commands.join(), r])).values();
      box.querySelector(".redo dd").append(...[...once].map((r) => redoView(r, p.path, page)));
    }
    for (const f of folders) if (about.folders.has(f.path)) f.tell(about.folders.get(f.path));
  };
  page.about(p).then(tell, () => {}); // (without the answers, what is there stays)
  return [pathButton(p.path, t("在视图里定位"), () => page.reveal(p.path), { class: "path narrow" }), ...placeNotes(items), h("ul", { class: "folders" }, folders), parts, facts, h("div", { class: "costs" }, costs)];
}

/** The same with a head, beside the list. */
export function detailOf(p, items, page) {
  return [
    h("header", null,
      h("h2", null, visible(p.name)),
      h("div", { class: "line" }, p.link && h("span", { class: "tag" }, t(LINKS[p.link])), p.alone && h("span", { class: "tag" }, t("不在项目里")), placeTags(items)),
      pathButton(p.path, t("在视图里定位"), () => page.reveal(p.path))),
    ...insideOf(p, items, page).filter((e) => !e.classList.contains("narrow")),
  ];
}
