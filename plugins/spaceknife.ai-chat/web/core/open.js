// Open questions: "analyse this", "where did the space go". They call for charts, of what is special about
// this data; models left to themselves draw the folders once more, which the map beside the chat shows
// already. So the plugin sees to it: it looks at the data itself and says what stands out (traits.js), it
// says with the question how to go about it (`howTo`), it says so again with the answer of a tool that drew
// nothing new (`remind`), and when the answer is there without any such chart, it asks for one, once
// (`more`). Which charts, and how many, is up to the model.

import { DESIGN, tells } from "./design.js";

const OPEN = [
  /分析|概览|概况|总览|体检|报告|诊断|(?:整体|总体|大致|大概)(?:情况|上|看)?|看看|看一?下|看一看|瞧瞧|梳理|盘点|总结一下/,
  /(?:空间|磁盘|硬盘|盘|容量|地方)[^，。,.!?！？]{0,8}(?:去哪|哪去|去了哪|哪里|哪儿|用在|花在|被什么|被谁|不够|满了|快满)|(?:什么|谁|哪些?)[^，。,.!?！？]{0,6}占[^，。,.!?！？]{0,4}(?:地方|空间)|都是(?:些)?什么占/,
  /(?:怎么|如何|怎样|该|能|可以|帮我|哪些)[^，。,.!?！？]{0,8}(?:清理|清掉|腾|整理|瘦身|释放)|(?:清理|整理|优化)(?:建议|方案|计划)|(?:一些|几张|合适的)[^，。,.!?！？]{0,6}(?:图|图表)/,
  /\banaly[sz]e|\banalysis\b|\boverview\b|\bbreak ?down\b|\bsummar(?:y|i[sz]e)\b|\breport\b|\bhave a look\b|\btake a look\b|\blook (?:it |this |them |that )?over\b|\bcheck (?:it |this )?out\b/i,
  /\bwhere (?:did|does|has|is|are|was)\b.{0,30}\b(?:space|storage|room|disk|drive|gigabytes|gb)\b|\bwhat(?:'s| is| has| does)?\b.{0,16}\b(?:tak|us|eat|fill|hog)(?:es|ing|en|ed|s|e|ting)?\b.{0,16}\b(?:space|storage|room|disk|drive)\b/i,
  /\b(?:how|what|help|where)\b.{0,24}\b(?:clean(?:ing)?(?: (?:it|this|things))?(?: up)?|free(?: up)?|tidy|declutter)\b|\b(?:some|a few|suitable)\b.{0,12}\bcharts?\b/i,
];
/** About one thing, or a number: that is answered, not looked over. And whoever wants no charts gets none. */
const CLOSED = /选中|这一?[项件]|这个(?!盘|磁盘|硬盘|电脑|文件夹|目录|扫描|项目|工程|仓库|库)|这几[个项件]|切到|切换到|图上|火焰图|是什么意思|是做什么|能不能删|能删吗|可以删|可不可以|多大|有多少|还剩|在哪个|删除篮|(?:不要|别|不用|无需)[^，。,.!?！？]{0,4}(?:图|画)|\bselected\b|\bon the map\b|\bswitch to\b|\b(?:this|that) (?:file|item|one)\b|\bwhat (?:is|does|are) (?:this|that|these|it)\b|\b(?:how|what) (?:big|large|much|many|size)\b|\bdelete basket\b|\b(?:no|without|don't)\b.{0,12}\b(?:charts?|draw)/i;

/** Whether a question is an open one, by its words. About a few items it isn't; all that the map shows is no few items. */
export const isOpen = (m) => !m.quotes?.items.some((q) => q.kind !== "view") && m.text.length < 600 && OPEN.some((x) => x.test(m.text)) && !CLOSED.test(m.text);

/** The language a text is in, as far as its letters tell; null: as the user writes. */
const LANGUAGES = [
  [/[\u3040-\u30ff]/, "Japanese"],
  [/[\uac00-\ud7af]/, "Korean"],
  [/[\u3400-\u9fff]/, "Chinese"],
];
const tongue = (text) => LANGUAGES.find(([letters]) => letters.test(text)) ?? null;

/** Whether what a chart says is in other letters than the question: small models slip into English. */
export const inOtherLetters = (question, words) => {
  const of = tongue(question);
  return of && words.length > 0 && !words.some((w) => of[0].test(w)) ? of[1] : null;
};

const names = (question) => `Write every title and name in ${tongue(question)?.[1] ?? "the language of the user's message"}.`;
const PURPOSE = "What the space is used for is often worth one: groups you name, one `total` for each with all its `paths`, wherever they lie, and `rest_of` for what is left.";
const tagged = (text) => `<how_to_answer>\n${text}\n</how_to_answer>`;

/** What goes along with an open question. */
export const howTo = (question) =>
  tagged(`SpaceKnife adds this: the question is an open one, so answer it with charts, where they say more than words.
1. Look first (several lookups at once): go into the largest folders until you know what the big things in them are for. Answers of the tools may have \`stands_out\`: facts SpaceKnife noticed about that folder. They are material, no order: whether one is worth a chart, and which form shows it, is for you to judge.
2. Ask what a person who knows this computer well would point out, and in what order they would tell it. Draw with \`${DESIGN}\` what carries that story: usually several charts, as many as it takes, each from its own side and in the form that shows its point best; none that would look alike for any folder. ${PURPOSE} The map beside the chat shows the folders by size already.
3. Write a little, draw, go on: each chart beside the words it belongs to. No table or list of what charts show; a table only for advice and what it costs the user. ${names(question)}
If nothing has been scanned yet, scan first or say so.`);

/** What the answer of a tool says when there still is no such chart. */
export const remind = (question) => `No chart says more than the map does yet. Draw what stands out in this data with ${DESIGN}. ${PURPOSE} ${names(question)}`;

/** What the plugin asks for when an answer came without one. */
export const more = (question) => tagged(`SpaceKnife adds this: the user asked an open question, and there is no chart yet that says more than the map. Draw now, with \`${DESIGN}\`, what stands out in this data. ${PURPOSE} ${names(question)} Look into large folders first if you don't know what is in them. Then write at most two sentences about what it shows, and nothing you said already. If there is really nothing to draw, say so in one short sentence.`);

/** What has to be looked up before anything can be drawn. */
const LOOKS = ["describe", "list_children", "find", "cleanup_candidates", "compare_folders", "chart", DESIGN];

/** Whether a chart that says something is still missing for the question: it was an open one, and there is
 *  none since. */
export const lacking = (chat, question) => !!question?.how && !chat.messages.slice(chat.messages.indexOf(question) + 1).some((m) => tells(m.chart));

/** Whether to ask for it once more, now that the answer is there. */
export function askMore(chat, question) {
  if (!lacking(chat, question)) return false;
  const since = chat.messages.slice(chat.messages.indexOf(question) + 1);
  return !since.some((m) => m.role === "more") && since.some((m) => m.role === "tool" && m.ok && LOOKS.includes(m.name));
}
