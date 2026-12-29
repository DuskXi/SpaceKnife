// The list as a CSV file. Names of files come from anywhere: a cell that a spreadsheet would take for a
// formula gets a `'` in front of it. So does what would be a cell of its own where a `;` or a tab separates
// them (Excel goes by the country): quotes don't keep it together there.

import { lastWork } from "./choose.js";
import { ago, size, t } from "./i18n.js";
import { NEEDS } from "./kinds.js";
import { datesText, placeText, proofText, reasonText } from "./words.js";

const cell = (v) => {
  let s = String(v ?? "").replace(/([;\t\r\n])(?=[\s"]*[=+\-@＝＋－＠])/g, "$1'");
  if (/^(\s*[=+\-@＝＋－＠]|[\t\r\n])/.test(s) && typeof v !== "number") s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
/** With a mark at the start by which Excel knows that it is UTF-8. */
const file = (rows) => `\ufeff${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
const day = (at) => (at == null ? "" : new Date(at).toISOString().slice(0, 10));

/** That the list isn't all there is, for whoever reads the file without the page. */
const rest = (cut) => (cut ? [[t("没有查全：东西太多，只有最大的一部分。没有列出来的，不等于没有。")]] : []);

export function listAsCsv(chosen, unsure, cut = false) {
  const head = [t("项目"), t("项目位置"), t("文件夹"), t("类别"), t("大小（字节）"), t("大小"), t("源码上次改动"), t("最近一次写入"), t("多久以前"), t("产物上次写入"), t("所在仓库上次写入"), t("判断"), t("依据或原因"), t("重新生成"), t("怎么重新生成"), t("会丢什么"), t("云盘、网络盘"), t("另外注意")];
  const rows = chosen.flatMap(({ project: p, items }) =>
    items.map((i) => [p.name, p.path, i.path, t(i.kind.title), i.size, size(i.size), day(p.changed), day(p.last), lastWork(p) === null ? "" : ago(p.last), day(p.made), day(p.around), t("认出来了"), proofText(i.proof), t(NEEDS[i.kind.need]), t(i.kind.redo), t(i.kind.lost), placeText(i.place)?.[1], [datesText(p), ...i.notes.map(reasonText)].filter(Boolean).join(" ")]),
  );
  const doubts = unsure.map((i) => ["", i.project, i.path, i.kind ? t(i.kind.title) : "", i.size, size(i.size), "", "", "", "", "", t("拿不准"), [i.doubt, ...i.notes].map(reasonText).join(" "), "", "", "", placeText(i.place)?.[1], ""]);
  return file([head, ...rows, ...doubts, ...rest(cut)]);
}

export function cachesAsCsv(caches, cut = false) {
  const head = [t("缓存"), t("位置"), t("大小（字节）"), t("大小"), t("官方命令"), t("说明")];
  return file([head, ...caches.map((c) => [t(c.cache.title), c.path, c.size, size(c.size), c.cache.commands.join(" ; "), t(c.cache.text)]), ...rest(cut)]);
}
