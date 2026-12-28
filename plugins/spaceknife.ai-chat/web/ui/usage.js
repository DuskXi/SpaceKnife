// How much the model reads and writes, and what fills its context: the line that moves while an answer
// comes, the steps of one that is there, and the parts behind the ring at the box one writes in.

import { count, t } from "../core/i18n.js";
import { h } from "./dom.js";

const about = (n, exact) => `${exact ? "" : "≈"}${count(Math.round(n))}`;
const speed = (n) => (n < 10 ? n.toFixed(1) : count(Math.round(n)));

/** What goes on right now, in words that change with it: `{ words, speed }`, `speed` for beside
 *  "thinking". */
export function nowOf(live) {
  if (!live) return null;
  const secs = Math.floor(live.seconds);
  const waited = secs >= 3 ? t("，已经 {n} 秒", { n: secs }) : "";
  const pace = [live.speed != null && t("每秒约 {n} token", { n: speed(live.speed) }), live.wrote >= 1 && t("写了约 {n}", { n: count(Math.round(live.wrote)) })].filter(Boolean).join(" · ");
  // (a call often comes all at once: till then nothing is seen of it)
  const silent = live.silent >= 2 ? t("{n} 秒没有新的字，可能在写要查什么", { n: Math.floor(live.silent) }) : "";
  const line = [pace, silent].filter(Boolean).join(" · ");
  switch (live.phase) {
    case "reading":
      return { words: `${t("在读 {n} token", { n: about(live.reads, live.exact) })}${waited}` };
    case "thinking":
      return { words: "", speed: line };
    case "writing":
      return { words: [t("在写"), line].filter(Boolean).join(" · ") };
    case "calling":
      return { words: [t("在写要查什么"), line].filter(Boolean).join(" · ") };
    case "looking":
      return { words: `${t("在查")}${waited}` };
    default:
      return { words: `${t("在连模型服务")}${waited}` };
  }
}

const average = (several, n) => (several ? t("平均每秒 {n} token", { n }) : t("每秒 {n} token", { n }));

/** What the steps of one answer read and wrote: `{ words, rows }`. */
export function stepsOf(answers) {
  const steps = answers.map((m) => m.usage ?? {}).filter((u) => u.input || u.output);
  const sum = (k) => steps.reduce((n, u) => n + (u[k] ?? 0), 0);
  const [read, wrote] = [sum("input"), sum("output")];
  // (only of steps that say both)
  const timed = steps.filter((u) => u.output && (u.writeMs > 0 || u.speed));
  const ms = timed.reduce((n, u) => n + (u.writeMs > 0 ? u.writeMs : (u.output * 1000) / u.speed), 0);
  // (a call that was wrong twice, written once more by its form: agent.js, `rewrite`)
  const again = answers.reduce((n, m) => n + (m.rewrote ?? 0), 0);
  const words = [
    steps.length > 1 && t("{n} 步", { n: steps.length }),
    read > 0 && t("读了 {n} token", { n: count(read) }),
    wrote > 0 && t("写了 {n} token", { n: count(wrote) }),
    ms > 0 && average(steps.length > 1, speed((timed.reduce((n, u) => n + u.output, 0) * 1000) / ms)),
    again > 0 && t("让它重写了 {n} 次", { n: again }),
  ].filter(Boolean);
  const pace = (n, time) => (n > 0 && time > 0 ? t("（{s} 秒，每秒 {n}）", { s: (time / 1000).toFixed(time < 10_000 ? 1 : 0), n: speed((n * 1000) / time) }) : "");
  const rows = steps.map((u, i) => ({
    name: t("第 {n} 步", { n: i + 1 }),
    read: u.input ? `${t("读 {n}", { n: count(u.input) })}${pace(u.input - (u.cached ?? 0), u.readMs)}${u.cached ? t("，其中 {n} 有缓存", { n: count(u.cached) }) : ""}` : "",
    wrote: u.output ? `${t("写 {n}", { n: count(u.output) })}${pace(u.output, u.writeMs > 0 ? u.writeMs : u.speed ? (u.output * 1000) / u.speed : 0)}` : "",
  }));
  // (Ollama says how long it read, not how much of it it still had)
  const unsure = steps.some((u) => u.input && u.readMs > 0 && u.cached == null);
  return { words, rows, unsure };
}

/** The steps one below the other. */
export const stepsView = ({ rows, unsure }) =>
  h("ul", { class: "steps" }, rows.map((r) => h("li", null, h("span", { class: "muted" }, r.name), h("span", null, r.read), h("span", null, r.wrote))), unsure && h("li", { class: "muted" }, t("读过的部分，服务可能还留着，不用再读，所以读的速度会显得很快。")));

/** What fills the context, largest parts of a kind together: a bar, and a row for each. */
export function partsView(used, nameOf) {
  const p = used.parts;
  const results = Object.entries(p.results ?? {}).filter(([, n]) => n >= 1).sort((a, b) => b[1] - a[1]);
  const free = Math.max(0, used.limit - used.tokens - used.reserve);
  const rows = [
    ["system", t("系统说明"), p.system],
    ["tools", t("工具的说明"), p.tools],
    ["question", t("你的问题"), p.question],
    ["results", t("查到的结果"), results.reduce((n, [, x]) => n + x, 0), results],
    ["model", t("模型想的和写的"), p.model],
    ["summary", t("前面内容的摘要"), p.summary],
    ["reserve", t("给回答留的"), Math.min(used.reserve, Math.max(0, used.limit - used.tokens))],
    ["free", t("还剩"), free],
  ].filter(([, , n]) => n >= 1);
  const line = (key, name, n, kids) =>
    h("li", { class: `of-${key}` }, h("span", { class: "swatch", "aria-hidden": "true" }), h("span", { class: "of" }, name), h("span", { class: "value" }, about(n, ["reserve"].includes(key))), h("span", { class: "part" }, `${n / used.limit < 0.01 ? "<1" : Math.round((100 * n) / used.limit)}%`), kids?.length > 0 && h("ul", null, kids.map(([tool, x]) => h("li", null, h("span", { class: "of muted" }, nameOf(tool)), h("span", { class: "value muted" }, about(x, false))))));
  return [
    h("p", { class: "strong" }, t("上下文：用了 {a}，一共 {b} token", { a: about(used.tokens, used.exact), b: count(used.limit) })),
    h("div", { class: "fills", "aria-hidden": "true" }, rows.map(([key, , n]) => h("span", { class: `of-${key}`, style: `flex:${n} 1 0` }))),
    h("ul", { class: "made-of" }, rows.map(([key, name, n, kids]) => line(key, name, n, kids))),
    h("p", { class: "muted small" }, t("带「≈」的是估的：服务只说总数，各样是按字数分的。")),
  ];
}
