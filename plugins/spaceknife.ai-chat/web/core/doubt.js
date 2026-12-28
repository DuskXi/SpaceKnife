// Paths in an answer that are said to be ready to go, while SpaceKnife's own rules don't know what they
// are: that is only the model's opinion, and a file's name can have talked it into it. They get a mark
// in the answer (ui/markdown.js). Nothing here goes by what the model says about itself: which paths
// stand where cleaning up is spoken of is read from the text, and what is known is asked of the program.

import { blocks, inlines } from "./markdown.js";
import { callsOf, textOf } from "./messages.js";
import { Paths, samePath, within } from "./paths.js";

/** Talk of cleaning up. Rather a word too many: a mark that wasn't needed does no harm. */
const CLEANING = /删|清理|清掉|清除|清空|腾|不需要|没用|没有用|不要了|可以不要|扔|移除|卸载|回收|处理掉|垃圾|缓存|delet|remov|clean|clear|free up|get rid|safe|junk|trash|useless|unneeded|not need|don't need|no longer need|uninstall|purge|recycl|discard|\bgo\b|cache/i;

/** The most candidates that are asked for at once, and the most paths looked at one by one. */
const MANY = 200;
const EACH = 40;

/** Every path in the inlines of a text, as the program writes it. */
function pathsIn(text, paths, out) {
  const walk = (list) => {
    for (const x of list) {
      if (x.type === "path" || x.type === "code") {
        const full = paths.resolve(x.text);
        if (full) out.add(full);
      } else if (x.kids) walk(x.kids);
    }
  };
  walk(inlines(text, paths.at));
}

/** The paths that stand where an answer speaks of cleaning up: in the same paragraph, table or list, or
 *  below a heading or after a line that does; all of them when the question was about it. */
export function claimed(answer, question, paths) {
  const out = new Set();
  const all = CLEANING.test(question);
  const texts = (b) => {
    if (b.type === "list") return b.items.flatMap((i) => i.blocks.flatMap(texts));
    if (b.type === "table") return [...b.head, ...b.rows.flat()];
    if (b.type === "quote") return b.blocks.flatMap(texts);
    return b.text === undefined ? [] : [b.text];
  };
  let under = 0; // the level of a heading that speaks of it, while it lasts
  let before = false; // whether the block just before did
  for (const b of blocks(answer)) {
    const here = texts(b);
    const says = here.some((x) => CLEANING.test(x));
    if (b.type === "h") under = says ? (under && under < b.level ? under : b.level) : under && b.level <= under ? 0 : under;
    if (all || says || under || (before && b.type !== "p")) for (const x of here) pathsIn(x, paths, out);
    before = says;
  }
  return out;
}

/** Which of `list` SpaceKnife's own rules don't know, nor any folder around them; null when that can't
 *  be asked. An extension pack's word doesn't count: it isn't SpaceKnife's. */
export async function unknown(list, scan_id) {
  try {
    const said = await sk.tools.call("cleanup_candidates", { scan_id, limit: MANY });
    const known = (said.candidates ?? []).filter((c) => !c.from_extension_pack).map((c) => c.path);
    const left = list.filter((p) => !known.some((k) => samePath(p, k) || within(p, k)));
    if (!said.more) return left;
    // more than fit: the rest one by one
    const out = [];
    for (const [i, path] of left.entries()) {
      const about = i < EACH ? (await sk.tools.call("describe", { scan_id, path, top: 1 }).catch(() => null))?.about : null;
      if (!about || about.from_extension_pack) out.push(path);
    }
    return out;
  } catch {
    return null;
  }
}

/** Marks the answers to the last question: `unsure`, the paths in it that need the mark. */
export async function doubt(chat) {
  const at = chat.messages.findLastIndex((m) => m.role === "user");
  if (at < 0) return [];
  const paths = new Paths();
  const calls = new Map(chat.messages.filter((m) => m.role === "assistant").flatMap((m) => callsOf(m).map((c) => [c.id, c])));
  for (const m of chat.messages) {
    if (m.role === "tool" && m.ok && calls.has(m.call)) paths.take(calls.get(m.call), m.text);
    for (const r of m.chart?.rows ?? []) paths.add(r.path, m.chart.scan);
  }
  const { text, view } = chat.messages[at];
  const marked = [];
  for (const m of chat.messages.slice(at + 1)) {
    if (m.role !== "assistant" || !textOf(m)) continue;
    const by = new Map(); // scan → paths
    for (const p of claimed(textOf(m), text, paths)) {
      const scan = paths.scanOf(p) ?? view?.scan_id;
      if (scan) by.set(scan, [...(by.get(scan) ?? []), p]);
    }
    const out = [];
    for (const [scan, list] of by) out.push(...((await unknown(list, scan)) ?? []));
    if (!out.length && !m.unsure) continue;
    m.unsure = out;
    marked.push(m);
  }
  return marked;
}
