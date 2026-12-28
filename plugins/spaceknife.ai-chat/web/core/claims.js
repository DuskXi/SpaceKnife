// What the words on a chart claim that the chart itself can answer: which is the largest, whether something is more
// than half. The model hears what isn't so, with the numbers, and says it better (agent.js); what it leaves as it was
// is marked for the user. Nothing here changes a word.

import { nameOf } from "./paths.js";

const MOST_ = /最大|最多|最高|最占|第一(?!次|步|层)|头号|\b(?:largest|biggest|most(?! of)|highest|number one|top one)\b/i;
const LEAST_ = /最小|最少|最低|\b(?:smallest|least|fewest|lowest)\b/i;
const FREE = /剩|空|余|可用|\b(?:free|left|room|available|remaining)\b/i;
const FULL = /满|紧|挤|\b(?:full|tight|crowded)\b/i;
const HALF = /大半|过半|多半|超过一半|一半以上|一多半|\b(?:more than half|over half|most of)\b/gi;

const sum = (l) => l.reduce((n, x) => n + x, 0);
/** What a row may be called in a sentence. */
const calls = (r) => [r.name, r.path && nameOf(r.path), r.drive && r.drive.replace(/[\\/:]+$/, "")].filter((x) => x && x.length <= 60);

/** Where a row is spoken of in a text, or -1; not where it is only the place: "in it", "里最大的". */
function spokenOf(text, r) {
  for (const name of calls(r)) {
    for (let at = text.toLowerCase().indexOf(name.toLowerCase()); at >= 0; at = text.toLowerCase().indexOf(name.toLowerCase(), at + 1)) {
      const [before, after] = [text.slice(0, at), text.slice(at + name.length)];
      // (a letter of a word is no name)
      if (/[\p{L}\p{N}]$/u.test(before) && /^[a-z0-9]/i.test(name) && /[a-z0-9]$/i.test(before)) continue;
      if (/^[a-z0-9]/i.test(after) && /[a-z0-9]$/i.test(name)) continue;
      if (/^\s*[:：]?\\?\s*(?:盘|文件夹|目录)?\s*(?:里|中|内|下|上|的(?!最|是))/.test(after) || /\b(?:in|inside|of|under)\s*['"“「]?$/i.test(before)) continue;
      return at;
    }
  }
  return -1;
}

/** Whether a panel has something that makes up more than half: a row, or the few largest together. */
const hasHalf = (p) => {
  const all = p.total > 0 ? p.total : 0;
  if (!all || p.measure === "change") return false;
  const values = p.rows.filter((r) => !r.stand && !r.level).map((r) => Math.abs(r.value)).sort((a, b) => b - a);
  const top = p.rows.filter((r) => r.level === 1).map((r) => r.value).sort((a, b) => b - a);
  return sum((values.length ? values : top).slice(0, 5)) > all / 2;
};

/** A text without the words for "more than half" that are true of these panels. */
export const withoutTrueHalves = (text, panels) => (panels.some(hasHalf) ? text.replace(HALF, "") : text);

const ROUGH = [[/(?:好)?几十\s*(?:来)?\s*(?:个(?!月)|项|份|次)?|\bdozens?(?: of)?\b/gi, 20, 100], [/(?:好)?几百\s*(?:个(?!月)|项|份|次)?|\bhundreds(?: of)?\b/gi, 200, 1000], [/(?:好)?几千\s*(?:个(?!月)|项|份|次)?|\bthousands(?: of)?\b/gi, 2000, 10_000], [/(?:好)?几万\s*(?:个(?!月)|项|份|次)?/g, 20_000, 100_000]];
/** A text without its rough counts ("dozens") that one of `counts` bears out. */
export const withoutTrueCounts = (text, counts) => ROUGH.reduce((x, [re, from, to]) => (counts.some((n) => n >= from && n < to) ? x.replace(re, "") : x), text);

/** What a text says of a panel that isn't so: `{ said, name, value, other, best }`, the row it speaks of and the
 *  one of which it is true, with their numbers; null when it is right, or can't be told. */
export function untrue(text, p) {
  if (!text || p.rows.length < 2 || ["heat", "flow", "calendar", "line", "area", "histogram"].includes(p.mark)) return null;
  const [most, least] = [MOST_.exec(text), LEAST_.exec(text)];
  if (!!most === !!least) return null; // (nothing of the kind, or both at once: then it can't be told which is meant)
  const rows = p.rows.filter((r) => !r.stand && !(p.mark === "flame" || p.mark === "polar" ? r.level !== 1 : false));
  const named = rows.filter((r) => spokenOf(text, r) >= 0);
  if (named.length !== 1) return null;
  const [r] = named;
  // (the smallest of those that are shown is not the smallest there is)
  if (least && (p.cut || p.rest)) return null;
  const by = p.mark === "drives" ? (FREE.test(text) ? [(x) => x.free] : FULL.test(text) ? [(x) => x.value / x.total] : [(x) => x.value, (x) => x.free, (x) => x.total, (x) => x.value / x.total]) : [(x) => (p.measure === "change" ? x.value : Math.abs(x.value)), (x) => Math.abs(x.value)];
  const wins = (f) => rows.every((x) => (most ? f(r) >= f(x) : f(r) <= f(x)));
  if (by.some(wins)) return null;
  const f = by[0];
  const best = rows.reduce((a, x) => ((most ? f(x) > f(a) : f(x) < f(a)) ? x : a));
  return { said: (most ?? least)[0], name: r.name, value: f(r), best: best.name, other: f(best) };
}
