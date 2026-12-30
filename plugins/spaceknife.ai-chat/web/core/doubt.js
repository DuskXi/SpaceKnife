// Paths in an answer that are said to be ready to go, while SpaceKnife's own rules don't know what they
// are, or know and say to keep them: that is only the model's opinion, and a file's name can have talked it into it. They get a mark
// in the answer (ui/markdown.js). Nothing here goes by what the model says about itself: which paths
// stand where cleaning up is spoken of is read from the text, and what is known is asked of the program.

import { placesOf } from "./charts.js";
import { blocks, inlines } from "./markdown.js";
import { callsOf, textOf } from "./messages.js";
import { doubtful, sourcesOf } from "./numbers.js";
import { flat, Paths, samePath, within } from "./paths.js";

/** That something can go, isn't needed, or gets thrown out. Rather a word too many: a mark that wasn't
 *  needed does no harm, one that is missing may. */
const GOES = /删|清理|清掉|清除|清空|腾|不需要|没用|没有用|不要了|可以不要|扔|移除|卸载|回收|处理掉|放心|丢[掉了弃]|不影响|用不[着上]|没必要留|不必留|垃圾|delet|remov|clean|clear|free up|get rid|safe|junk|trash|useless|unneeded|not need|don't need|no longer need|uninstall|purge|recycl|discard|erase|wipe|throw|won't miss|\bgo\b/i;
/** What a kind of files is called that can mostly go. Whoever calls something that says so of it, but of nothing beside it. */
const CACHE = /缓存|cache/i;

// (the word first, then what is before it: a look back at every letter would take long)
const any = (...list) => new RegExp(list.map((x) => x.source).join("|"), "gi");
/** Words that hold one of those and never mean it, whoever writes them: only the word itself is passed over, not
 *  what stands around it. */
const ELSEWISE = any(
  /腾讯|图腾|腾冲|[折沸奔]腾/,
  /\bunclear|\bnuclear|\bclear(?:ly|er|est)\b|\bsafe(?:ty|guard)|\bremovable(?=\s(?:drive|disk|disc|media|medium|storage|device|volume|usb)s?\b(?!-))/,
  // where something is, or went (what is ready to go, or can, stays)
  /\bgo\b(?<=\bwhere (?=(?:did|does|do|has|have|is|was|all|my|your|our|the|it|its|this|that|these|those|\d)\b)(?:(?!\b(?:can|could|may|might|should|must|let|to|go)\b)(?:[^.,;:?!，。；：？！\n]|[.,](?=\d))){0,80}\bgo)/,
);
/** What the user's own question may mean besides: nobody is being talked into anything there. */
const ASKED = any(
  // going somewhere; plain to see; kept well
  /\bgo(?=\s(?:to|into|through|over|back|up|down|from|deeper|further|beyond|there|here|online)\b)(?!\s(?:in)?to (?:the |your |my )?(?:bin|trash|basket|delete|recycle))(?<!\b(?:can|could|may|might|should|must|let|(?:has|have|had|got|ready|safe|free|good|okay|ok) to)\b[^?!\n]{0,90}go)/,
  /\ba clear(?=\s[a-z])|\b(?:is|are|was|be|it|that|not|very|more|quite|as|and) clear(?=\s*(?:[.,;:!?)]|$|(?:that|enough|about|on|if|whether|how|why|what|which|who|where)\b))/,
  /\bsafe\b(?! to\b)(?<=\b(?:keep|keeps|kept|keeping)(?:\s(?!(?:is|are|it's|was|were|be)\b)[\w']{1,20}){0,4}\ssafe)/,
  // no need for the program or the model to do something
  /\b(?:don't|do not) need to (?=(?:scan|check|draw|show|list|explain|sign|log|wait|repeat|do)\b)/,
  /不需要(?=[你您再先]{0,2}(?:画|说|列|解释|查|扫|联网|登录|管理员)(?![了的]))/,
  // what is in the recycle bin, or how much
  /(?<![进到入去放扔丢送移挪拖塞]在?)回收站(?=[里中]?(?:还|也|现在|目前|一共)?(?:有(?!必要)|占|是空)|[里中][？?的])/,
  /\brecycle bin\b(?<=\b(?:what|what's|how much|how many|anything)(?: is| are| do i have)? in (?:the|my) recycle bin)|\brecycle bin\b(?=\s(?:holds?|has|have|contains?|takes?|uses?|is (?:empty|full|\d))\b)/,
  // what is gone already, or lost
  /(?:删|清理?|卸载|移除|扔)[掉除光]?了(?=(?:什么|哪些|多少)(?:东西|文件夹?|内容|项目?|空间)?\s*(?:[。？?！!]|$))|(?:已经|刚刚?|之前|上次|昨天)[我你被手动自己都]{0,4}(?:删|清理?|卸载|移除|扔)[掉除光]?[过了]?(?=的)/,
  /\b(?:deleted|removed|cleaned|cleared|uninstalled)\b(?<=\b(?:was|were|(?:has|had) been|(?<!\b(?:should|could|might|must|may|would) )have been|have (?:i|we|you)|(?:i|we) have)\s(?:(?:already|just|recently|ever)\s)?\w+)|\b(?:delete|remove|clean|clear|uninstall)\b(?<=\bdid (?:i|we|you|they|it|windows)\s\w+)/,
  /[弄搞走]丢了?|丢了(?![也都还又])(?=[^。？！\n]{0,16}(?:找|在哪|去哪))/,
  // what wasn't used for long
  /没有?用(?<=(?:很久|好久|多久|一直|从来|年|月|天|周)(?:以上|多|都){0,2}没有?用)/,
  // caches, as one of several things
  /缓存(?<=、[^、，。？！\n]{1,12}[、和与及或]\s?缓存)|缓存(?=、[^、，。？！\n]{1,12}[、和与及或])|(?<=、)缓存(?=[、和与及或])/,
  /\bcaches?\b(?<=[\w-]{1,20},\s(?:(?:and|or)\s|[\w-]{1,20}(?:\s[\w-]{1,20})?\s(?:and|or)\s)?(?:[\w-]{1,20}\s)?caches?)|\bcaches?(?=,\s[\w-]{1,20}(?:,|\s(?:and|or)\b))/,
);

const goes = (text) => GOES.test(text.replace(ELSEWISE, " "));
/** Whether a text speaks of cleaning up: that something can go, or is only a cache. */
export const cleaning = (text) => CACHE.test(text) || goes(text);
/** Whether the user asks about that, so that whatever the answer names is meant. */
const asksIt = (question) => cleaning(question.replace(ASKED, " "));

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
  const all = asksIt(question);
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
    const says = here.some(cleaning);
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

/** Whether a row shows what is taken away, or of a drive what could go. */
const taken = (r, p) => (p.mark === "waterfall" ? r.value < 0 && !r.two && !p.from.some((f) => /change/.test(f.from)) : p.mark === "capacity" && !!r.away);

/** Which rows of a chart a model designed it says can go: every one, where anything on it speaks of that (or in the
 *  program's name), or its title of caches; else those called a cache or the recycle bin, and what is taken away. */
function meantIn(c, question) {
  const cache = (x) => typeof x === "string" && CACHE.test(x);
  const bin = (r) => r.named && /^(?:回收站|废纸篓|(?:the )?recycle bin)$/i.test(r.name);
  const titles = [c.title, ...c.panels.map((p) => p.title)];
  const bins = c.panels.flatMap((p) => p.rows.filter(bin).map((r) => r.name)).filter((x) => !titles.includes(x));
  if (asksIt(question) || cache(c.title) || c.words.some((x) => !bins.includes(x) && (goes(x) || /spaceknife/i.test(x)))) return () => true;
  return (r, p) => taken(r, p) || cache(p.title) || cache(r.say) || (r.named && cache(r.name)) || bin(r);
}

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
    const numbers = doubtful(textOf(m), sourcesOf(known), paths);
    if (JSON.stringify(numbers) === JSON.stringify(m.numbers ?? {})) continue;
    if (Object.keys(numbers).length) m.numbers = numbers;
    else delete m.numbers;
    counted.push(m);
  }
  if (counted.length) marks(counted);
  const marked = [];
  for (const m of chat.messages.slice(at + 1)) {
    const meant = !m.chart?.words || m.chart.unsure ? [] : placesOf(m.chart, meantIn(m.chart, text));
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
