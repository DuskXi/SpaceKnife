// What the plugin is doing, for the program to show: a loading picture while there is nothing to see, a
// line with a thin bar at the foot of the panel after that, a small dot at the icon (docs/plugins.md, section 5.7). The
// program draws it; a program that can't yet is asked first and left alone.

import { count, t } from "./i18n.js";

const can = () => typeof sk.busy?.set === "function" && (typeof sk.has !== "function" || !!sk.has("busy.set"));
let last = "";

/** Says what goes on, `{ text, detail?, done?, total?, stop?, show? }`, or null: nothing any more. The same is not
 *  said twice. */
export function say(what) {
  const now = JSON.stringify(what);
  if (now === last || (what === null && !last)) return;
  last = what === null ? "" : now;
  if (!can()) return;
  // (it is only shown: whatever goes wrong with it, the answer goes on)
  try {
    void Promise.resolve(what === null ? sk.busy.done() : sk.busy.set(what)).catch(() => undefined);
  } catch {}
}

/** The page can be seen now. */
export function ready() {
  try {
    void Promise.resolve(sk.ready?.()).catch(() => undefined);
  } catch {}
}

/** What to say while a conversation is answered; `g`: `{ chat, shortens?, checks?, hurry? }`, or nothing. */
export function doing(g) {
  if (!g) return null;
  if (g.checks) return { text: t("在核对") };
  const { live, messages } = g.chat;
  const m = messages.findLast((x) => x.role === "assistant");
  const more = { ...(m?.by?.model && { detail: m.by.model }), stop: true };
  if (g.shortens) return { text: t("在压缩前面的内容…"), ...more };
  // (written, and only being stored: nothing new to say)
  if (g.hurry) return { text: t("在回答"), ...more };
  if (!live) return { text: t("在连模型服务"), stop: true };
  if (m?.loading) return { text: t("Ollama 在把模型载入显存"), ...more };
  // (the program has a line for it at the foot of the panel, and sees to it that the page doesn't move while someone is in it)
  if (live.phase === "reading" && live.reads > 0) return { text: t("在读 {n} token", { n: `${live.exact ? "" : "≈"}${count(Math.round(live.reads))}` }), ...more };
  return { text: t("在回答"), ...more };
}
