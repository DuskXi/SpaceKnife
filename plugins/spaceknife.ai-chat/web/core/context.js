// What fits: the parts of a request and their tokens, how much is left, and the summary that takes
// the place of the earlier messages. Nothing is left out without the user knowing: when it gets
// full, the conversation waits until they choose (agent.js, ui/chat.js).

import { said as saidOf } from "./quotes.js";
import { asData, callsOf, ordered, textOf, whole, wordsOfUser } from "./messages.js";
import { guess } from "./tokens.js";

/** The messages that are sent: those after the summary, with it in front of the first question.
 *  `upTo`: only those before this message. */
export function sent(chat, before = null) {
  const until = before ? chat.messages.indexOf(before) : -1;
  const all = until < 0 ? chat.messages : chat.messages.slice(0, until);
  const s = chat.summary;
  if (!s) return whole(all);
  const at = all.findIndex((m) => m.id === s.upTo);
  if (at < 0) return whole(all);
  const rest = all.slice(at + 1);
  // the question being answered is itself among what was summed up: it is asked again
  if (rest[0]?.role !== "user") rest.unshift(all.slice(0, at + 1).findLast((m) => m.role === "user"));
  // with the user's words, not in the system prompt: there are file names in it
  rest[0] = { ...rest[0], text: `<earlier about="notes on the conversation so far">\n${s.text.replaceAll("<", "\u2039")}\n</earlier>\n\n${rest[0].text}` };
  return whole(rest);
}

const EACH = 6; // what a message takes besides its text

export function costOf(m) {
  if (m.role === "user") return EACH + guess(wordsOfUser(m));
  if (m.role === "tool") return EACH + guess(m.text);
  // (thinking of earlier questions doesn't go back everywhere: counted, to be on the safe side)
  return EACH + m.parts.reduce((n, p) => n + (p.type === "call" ? guess(p.name + JSON.stringify(p.args)) + 8 : guess(p.text)), 0);
}

/** Guessed tokens of a request: `{ system, tools, messages, all }`, corrected by `ratio`. */
export function measure({ system, tools, messages }, ratio = 1) {
  const parts = {
    system: guess(system) * ratio,
    tools: guess(JSON.stringify(tools)) * ratio,
    messages: messages.reduce((n, m) => n + costOf(m), 0) * ratio,
  };
  return { ...parts, all: Math.ceil(parts.system + parts.tools + parts.messages) };
}

/** The messages without the oldest results that were looked up, as many as it takes to save `over`
 *  tokens: `{ messages, left }`; null when that isn't enough. The newest stay: they are what is being
 *  answered. A question that needs many lookups can so be answered with little context. */
export function squeeze(messages, over) {
  const last = messages.findLastIndex((m) => m.role === "assistant");
  const out = [...messages];
  let left = 0;
  for (const [i, m] of messages.entries()) {
    if (over <= 0) break;
    if (m.role !== "tool" || i > last || m.text.length <= GONE.length * 2) continue;
    out[i] = { ...m, text: GONE };
    over -= guess(m.text) - guess(GONE);
    left++;
  }
  return over <= 0 && left ? { messages: out, left } : null;
}
const GONE = '{"left_out":"There is no room for this result any more. Go by what you know of it; look it up again only if you must."}';

/** Kept free for the answer. */
export const reserve = (limit) => Math.min(4096, Math.floor(limit / 4));

/** From here on the interface says that it is getting full. */
export const NEARLY = 0.8;

/** What the summary is written from: the messages so far, tool results shortened, within `room`
 *  tokens: `{ text, upTo, skipped }`; `upTo`: the last message it covers, `skipped`: how many of
 *  the first had no room even here. Null when there is nothing to sum up. */
export function toSummarise(chat, room) {
  const at = chat.summary ? chat.messages.findIndex((m) => m.id === chat.summary.upTo) + 1 : 0;
  const messages = chat.messages.filter((m) => m.role !== "assistant" || m.parts.length);
  const since = messages.filter((m) => chat.messages.indexOf(m) >= at);
  const last = since.findLastIndex((m) => m.role === "user");
  // a question that has no answer yet stays as it is, with what was looked up for it, unless there
  // is nothing else to sum up
  const open = !since.slice(last + 1).some((m) => m.role === "assistant" && !callsOf(m).length);
  const part = open && last > 0 ? since.slice(0, last) : since;
  if (!part.some((m) => m.role !== "user")) return null;
  // a line each, the text as a JSON string: nothing quoted in an answer can pass for a line of its own
  const line = (who, text) => `${who}: ${JSON.stringify(text)}`;
  const lines = part.flatMap((m) => {
    if (m.role === "user") return [line("User", m.text), m.quotes && line("User attached", asData(saidOf(m.quotes))), m.view && line("User was looking at", asData(m.view))];
    if (m.role === "more") return []; // (the plugin's own words, not the user's)
    if (m.role === "tool") return [line(`Result of ${JSON.stringify(m.name)}`, m.text.length > 1200 ? `${m.text.slice(0, 1200)} …` : m.text)];
    const calls = callsOf(m).map((c) => `${c.name} ${JSON.stringify(ordered(c.args))}`);
    return [textOf(m) && line("Assistant", textOf(m)), calls.length && line("Assistant looked up", calls.join("; "))];
  }).filter(Boolean);
  const before = chat.summary ? [line("Summary of what came before", chat.summary.text)] : [];
  let skipped = 0;
  const size = () => [...before, ...lines].reduce((n, l) => n + guess(l), 0);
  while (lines.length > 1 && size() > room) {
    lines.shift();
    skipped++;
  }
  return { text: [...before, ...lines].join("\n"), upTo: part.at(-1).id, skipped };
}
