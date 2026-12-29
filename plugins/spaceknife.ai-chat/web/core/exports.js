// A conversation as a text file (the program writes .txt, .json and the like only: a Markdown file
// can make its reader load pictures from elsewhere).

import { nameFor, placeOf } from "./quotes.js";
import { chartText } from "./charts.js";
import { callsOf, textOf } from "./messages.js";
import { t, size } from "./i18n.js";

const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function asText(chat, { results = false } = {}) {
  const out = [chat.title || t("对话"), when(chat.created), ""];
  const calls = new Map();
  for (const m of chat.messages) {
    if (m.role === "user") out.push(`## ${t("你")}  ${when(m.at)}`, "", m.text, ...(m.quotes?.items ?? []).map((q) => `- ${q.path && q.kind !== "view" ? q.path : `${nameFor(q)}${placeOf(q) ? `  ${placeOf(q)}` : ""}`}${q.bytes != null ? `  ${size(q.bytes)}` : ""}`), "");
    else if (m.role === "more") continue;
    else if (m.role === "assistant") {
      const text = textOf(m);
      for (const c of callsOf(m)) calls.set(c.id, c);
      if (text) out.push(`## ${m.by.model}  ${when(m.at)}`, "", text, "");
      if (m.chart) out.push(chartText(m.chart), "");
    } else {
      if (m.chart) {
        out.push(chartText(m.chart), "");
        continue;
      }
      const c = calls.get(m.call);
      out.push(`[${t("查询")}] ${m.name} ${JSON.stringify(c?.args ?? {})}`);
      if (results) out.push(m.text);
      out.push("");
    }
  }
  return out.join("\n");
}

export const asJson = (chat) => JSON.stringify({ title: chat.title, created: new Date(chat.created).toISOString(), summary: chat.summary?.text, messages: chat.messages }, null, 1);
