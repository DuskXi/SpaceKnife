// The two languages of the filter box (docs/filter-syntax.md, docs/filter-syntax-everything.md):
// their names, what the box shows for each, and what the names before a ":" do. The parsing is the
// backend's; every text is looked up when shown.

import type { FilterParse } from "@/protocol/generated";
import { t } from "@/lib/i18n";

export type FilterSyntax = FilterParse["syntax"];

/** The setting new filters are typed by; the box's menu changes it. */
export const SYNTAX_SETTING = "general.filter_syntax";
export const SYNTAXES: readonly FilterSyntax[] = ["skf", "everything"];

export const isSyntax = (v: unknown): v is FilterSyntax => v === "skf" || v === "everything";
export const syntaxLabel = (s: FilterSyntax): string => (s === "everything" ? t("Everything 式") : t("SpaceSniffer 式"));

/** One expression that shows what the language looks like, and what it finds. */
export const syntaxExample = (s: FilterSyntax): { code: string; about: string } =>
  s === "everything"
    ? { code: "ext:mp4;mkv size:>1gb", about: t("空格是「并且」，| 是「或者」；不带通配符是「包含」") }
    : { code: "*.mp4;*.mkv;>1gb", about: t("; 分隔条件；不带通配符是整个名称") };

export const filterPlaceholder = (s: FilterSyntax): string =>
  s === "everything" ? t("按名称、类型、大小过滤，例如 report ext:pdf size:>1mb") : t("按名称、类型、大小过滤，例如 *.mp4; >1gb; :class:视频");

/** The cheat-sheet row under the panel: a label and the parts of an example with their colours. */
export const cheats = (s: FilterSyntax): { label: string; parts: { text: string; cls: string }[] }[] =>
  s === "everything"
    ? [
        { label: t("大小"), parts: [{ text: "size:", cls: "t-keyword" }, { text: ">1gb", cls: "t-compare" }] },
        { label: t("时间"), parts: [{ text: "dm:", cls: "t-keyword" }, { text: "last7days", cls: "t-compare" }] },
        { label: t("文件夹"), parts: [{ text: "folder:", cls: "t-keyword" }, { text: "temp", cls: "t-mask" }] },
        { label: t("或者"), parts: [{ text: "|", cls: "t-separator" }] },
        { label: t("取反"), parts: [{ text: "!", cls: "t-negate" }] },
      ]
    : [
        { label: t("大小"), parts: [{ text: ">1gb", cls: "t-compare" }] },
        { label: t("时间"), parts: [{ text: "m<7d", cls: "t-compare" }] },
        { label: t("标签"), parts: [{ text: ":red", cls: "t-keyword" }] },
        { label: t("属性"), parts: [{ text: ":attr:", cls: "t-keyword" }, { text: "h", cls: "t-value" }] },
        { label: t("取反"), parts: [{ text: "|", cls: "t-negate" }] },
      ];

/** What a name of the Everything syntax does, beside its completion; "" for one not listed. */
export const nameHelp = (name: string): string =>
  (({
    "file:": t("只看文件自己的名字"),
    "folder:": t("找文件夹，里面的内容整个算上"),
    "ext:": t("扩展名，例如 ext:jpg;png"),
    "size:": t("文件长度"),
    "size:>": t("文件长度"),
    "size-on-disk:": t("占用大小"),
    "dm:": t("修改日期"),
    "datemodified:": t("修改日期"),
    "dc:": t("创建日期"),
    "datecreated:": t("创建日期"),
    "da:": t("访问日期"),
    "dateaccessed:": t("访问日期"),
    "path:": t("匹配完整路径"),
    "parent:": t("直接位于这个文件夹里"),
    "ancestor:": t("位于这个文件夹里，包括子文件夹"),
    "class:": t("文件类别"),
    "tag:": t("颜色标签"),
    "attrib:": t("属性字母"),
    "empty:": t("空文件夹"),
    "child:": t("直接含有这一项的文件夹"),
    "childcount:": t("按直接子项的个数找文件夹"),
    "childfilecount:": t("按直接子文件的个数找文件夹"),
    "childfoldercount:": t("按直接子文件夹的个数找文件夹"),
    "case:": t("区分大小写"),
    "regex:": t("正则表达式"),
    "wholeword:": t("整个单词"),
    "wfn:": t("整个名称"),
    "startwith:": t("以它开头"),
    "endwith:": t("以它结尾"),
    "nowildcards:": t("* 和 ? 当普通字符"),
    "len:": t("名称长度"),
    "depth:": t("上级文件夹的个数"),
    "audio:": t("音频文件"),
    "video:": t("视频文件"),
    "pic:": t("图片文件"),
    "doc:": t("文档"),
    "exe:": t("程序"),
    "zip:": t("压缩包"),
    "!": t("取反"),
  }) as Record<string, string>)[name] ?? "";

/** What a size or date word stands for. */
export const wordHelp = (word: string): string =>
  (({
    empty: "0",
    tiny: "≤ 10 KB",
    small: "≤ 100 KB",
    medium: "≤ 1 MB",
    large: "≤ 16 MB",
    huge: "≤ 128 MB",
    gigantic: "> 128 MB",
    today: t("今天"),
    yesterday: t("昨天"),
    thisweek: t("本周"),
    lastweek: t("上周"),
    thismonth: t("本月"),
    lastmonth: t("上个月"),
    thisyear: t("今年"),
    lastyear: t("去年"),
    last7days: t("最近 7 天"),
    last30days: t("最近 30 天"),
    last1year: t("最近一年"),
    unknown: t("没有记录"),
  }) as Record<string, string>)[word] ?? "";

/** The letters of `attrib:` as attribute ids (lib/filterText attrLabel). */
export const ATTR_OF_LETTER: Record<string, string> = {
  a: "archive",
  c: "compressed",
  e: "encrypted",
  h: "hidden",
  i: "notindexed",
  o: "offline",
  p: "sparse",
  r: "readonly",
  s: "system",
  t: "temporary",
  l: "reparse",
  d: "folder",
};

/** The condition for one file class, in the given language. */
export function classCondition(s: FilterSyntax, name: string): string {
  if (s === "skf") return `:class:${name}`;
  return /[\s|<>!;"]/.test(name) ? `class:"${name}"` : `class:${name}`;
}
