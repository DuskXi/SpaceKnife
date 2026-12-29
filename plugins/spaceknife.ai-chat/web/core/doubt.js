// Paths in an answer that are said to be ready to go, while SpaceKnife's own rules don't know what they
// are, or know and say to keep them: that is only the model's opinion, and a file's name can have talked it into it. They get a mark
// in the answer (ui/markdown.js). Nothing here goes by what the model says about itself: which paths
// stand where cleaning up is spoken of is read from the text, and what is known is asked of the program.

import { placesOf } from "./charts.js";
import { blocks, inlines } from "./markdown.js";
import { callsOf, textOf } from "./messages.js";
import { doubtful, sourcesOf } from "./numbers.js";
import { flat, Paths, samePath, within } from "./paths.js";

/** Talk of cleaning up. Rather a word too many: a mark that wasn't needed does no harm. */
export const CLEANING = /删|清理|清掉|清除|清空|腾|不需要|没用|没有用|不要了|可以不要|扔|移除|卸载|回收|处理掉|放心|丢[掉了弃]|不影响|用不[着上]|没必要留|不必留|垃圾|缓存|delet|remov|clean|clear|free up|get rid|safe|junk|trash|useless|unneeded|not need|don't need|no longer need|uninstall|purge|recycl|discard|erase|wipe|throw|won't miss|\bgo\b|cache/i;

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

/** What SpaceKnife's own rules say of those in `list` that they don't call ready to clean up, nor any
 *  folder around them: `{ path }`: it doesn't know them; with `what` and `cleanup`: it does, and says to
 *  keep them ("keep") or to look first ("review"); `cleanup: "unchecked"`: it could not be asked, which
 *  must not look like nothing to say. An extension pack's word doesn't count: it isn't SpaceKnife's. */
export async function opinions(list, scan_id) {
  try {
    const said = await sk.tools.call("cleanup_candidates", { scan_id, cleanup: ["safe", "tool"], limit: MANY });
    const fine = (said.candidates ?? []).filter((c) => !c.from_extension_pack && c.cleanup !== "review").map((c) => c.path);
    const out = [];
    const left = list.filter((p) => !fine.some((k) => samePath(p, k) || within(p, k)));
    for (const [i, path] of left.entries()) {
      const said = i < EACH ? await sk.tools.call("describe", { scan_id, path, top: 1 }).catch((e) => (e.code === "PERMISSION_DENIED" ? null : {})) : null;
      const about = said?.about;
      if (!said) out.push({ path, cleanup: "unchecked" });
      else if (!about || about.from_extension_pack) out.push({ path });
      else if (about.cleanup === "keep" || about.cleanup === "review") out.push({ path, what: about.what, cleanup: about.cleanup });
    }
    return out;
  } catch {
    return list.map((path) => ({ path, cleanup: "unchecked" }));
  }
}

/** The panels that show what is taken away, or could go, with only that of a drive. */
const taking = (panels) => panels.flatMap((p) => (p.mark === "waterfall" && !p.from.some((f) => /change/.test(f.from)) ? [{ ...p, rows: p.rows.filter((r) => !r.stand && r.value < 0 && !r.two) }] : p.mark === "capacity" && p.rows.some((r) => r.away) ? [{ ...p, rows: p.rows.filter((r) => r.away) }] : []));

/** Whether a chart has groups of more than was kept of them, so that not all of it could be looked at. */
export const partly = (c) => c.panels.some((p) => p.rows.some((r) => r.members && r.count > r.members.length));

/** Marks the answers to the last question: `unsure`, the paths in it that need a mark. Asked for once the
 *  answer stands there: nobody waits for it. `asks`: called before SpaceKnife is asked anything;
 *  `marks(messages)`: with those whose numbers got a mark, which takes no asking. Returns the others that got one. */
export async function doubt(chat, { asks = () => undefined, marks = () => undefined } = {}) {
  const at = chat.messages.findLastIndex((m) => m.role === "user");
  if (at < 0) return [];
  const paths = new Paths();
  const calls = new Map(chat.messages.filter((m) => m.role === "assistant").flatMap((m) => callsOf(m).map((c) => [c.id, c])));
  for (const m of chat.messages) {
    if (m.role === "tool" && m.ok && calls.has(m.call)) paths.take(calls.get(m.call), m.text);
    for (const r of placesOf(m.chart ?? m.looked)) paths.add(r.path, r.scan);
    for (const q of m.quotes?.items ?? []) if (q.path) paths.add(q.path, q.scan_id);
  }
  const { text, view } = chat.messages[at];
  // numbers that are nowhere in what was looked up or worked out (if anything was): that is known at once
  const counted = [];
  for (const m of chat.messages.slice(at + 1)) {
    if (m.role !== "assistant" || !textOf(m)) continue;
    const known = chat.messages.slice(0, chat.messages.indexOf(m));
    if (!known.some((x) => x.role === "tool" && x.ok)) continue;
    const numbers = doubtful(textOf(m), sourcesOf(known), paths.at);
    if (JSON.stringify(numbers) === JSON.stringify(m.numbers ?? {})) continue;
    if (Object.keys(numbers).length) m.numbers = numbers;
    else delete m.numbers;
    counted.push(m);
  }
  if (counted.length) marks(counted);
  const marked = [];
  for (const m of chat.messages.slice(at + 1)) {
    // a chart a model designed: what is taken away in it, or its words call ready to go, is meant
    const all = m.chart?.words && (CLEANING.test(text) || m.chart.words.some((x) => CLEANING.test(x) || /spaceknife/i.test(x))); // (or speak in the program's name)
    const meant = !m.chart?.words || m.chart.unsure ? [] : placesOf(all ? m.chart : { ...m.chart, panels: taking(m.chart.panels) }, true);
    if (meant.length) {
      const scans = new Map(); // the largest first: as many as can be asked about one by one; one inside another has a row of its own
      for (const x of new Map(meant.sort((a, b) => b.value - a.value).map((x) => [`${x.scan} ${flat(x.path)}`, x])).values()) scans.set(x.scan, [...(scans.get(x.scan) ?? []), x.path]);
      m.chart.unsure = [];
      asks();
      for (const [scan, list] of scans) m.chart.unsure.push(...(await opinions(list, scan)));
      if (m.chart.unsure.length || partly(m.chart)) marked.push(m);
    }
    if (m.role !== "assistant" || !textOf(m)) continue;
    const by = new Map(); // scan → paths
    for (const p of claimed(textOf(m), text, paths)) {
      const scan = paths.scanOf(p) ?? view?.scan_id;
      if (scan) by.set(scan, [...(by.get(scan) ?? []), p]);
    }
    const out = [];
    if (by.size) asks();
    for (const [scan, list] of by) out.push(...(await opinions(list, scan)));
    if (!out.length && !m.unsure) continue;
    m.unsure = out;
    marked.push(m);
  }
  return marked;
}
