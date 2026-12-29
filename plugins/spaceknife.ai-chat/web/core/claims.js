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

/** Of the few largest together, not of one. */
const FEW = /几(?:个|项|处|类|家|样)|少数|前\s*[\d一二三四五六七八九十]+\s*(?:个|项|名|大)?|这(?:几|两|三|四|五)|\b(?:a few|few|handful|top \w+|these)\b/i;
/** Words that name nothing in a sentence about more than half. */
const NOTHING = /最大|最多|头号|大头|单独|总共|全部|整个|一共|文件夹|文件|目录|东西|空间|地方|磁盘|硬盘|其中|里面|这里|超过|已经|几乎|差不多|[的占了就一两二三四五六七八九十几个项处类它有是都只光仅掉去被用这那里中上下和与在盘前]|\b(?:the|an?|one|two|three|four|five|top|few|folders?|files?|items?|things?|it|its|is|are|was|takes?|took|makes?|up|has|have|of|space|disk|drive|storage|all|this|that|these|those|here|in|on|just|only|single|alone|and|with|by|used?|largest|biggest|together|for|almost|already)\b/gi;
/** What a text says it of, or null when that is nothing with a name: `{ rows }`, those it may be; none: something that the
 *  chart doesn't have. */
function saidOf(text, p, rows) {
  const named = rows.filter((r) => spokenOf(text, r) >= 0);
  if (named.length) return { rows: named };
  const clause = text.split(/[，。；,;:：!！?？\n]/).find((x) => x.search(HALF) >= 0) ?? text;
  const around = new Set((p.from ?? []).map((f) => f.path && nameOf(f.path).toLowerCase()).filter(Boolean));
  const left = clause.replace(HALF, " ").replace(NOTHING, " ").toLowerCase().split(/[^\p{L}\p{N}_.-]+/u).filter((x) => /\p{L}/u.test(x) && !around.has(x));
  return left.length ? { rows: rows.filter((r) => left.some((x) => x.length > 1 && calls(r).some((n) => n.toLowerCase().includes(x)))) } : null;
}
/** Whether more than half is right: of the row that is spoken of, of those together when there are several; of the
 *  largest one when nothing is named, or of the five largest when it is said of a few. Of something that isn't in the
 *  chart it can't be told, so it isn't. */
function overHalf(text, p) {
  if (!(p.total > 0) || p.measure === "change") return false;
  const rows = p.rows.filter((r) => !r.stand && (r.level === undefined || r.level === 1));
  const of = saidOf(text, p, rows);
  const some = of ? of.rows : [...rows].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, FEW.test(text) ? 5 : 1);
  return sum(some.map((r) => Math.abs(r.value))) > p.total / 2;
}

/** A text without the words for "more than half" that are true of these panels. */
export function withoutTrueHalves(text, panels) {
  // (another chart on the card says nothing for a folder that isn't in it)
  const about = panels.filter((p) => saidOf(text, p, p.rows.filter((r) => !r.stand))?.rows.length);
  return (about.length ? about : panels).some((p) => overHalf(text, p)) ? text.replace(HALF, "") : text;
}

/** (tens of gigabytes are no number of things) */
const NO_UNIT = /(?!\s*(?:来|多|个|of\b)?\s*(?:[TGMKP]i?B|[TGMK]\b|兆|字节|%|成|倍|折|天|年|个?月|周|小时|percent|gigabytes?|terabytes?))/.source;
const rough = (text) => new RegExp(`(?:${text.source})${NO_UNIT}`, "gi");
const ROUGH = [
  [rough(/(?:好)?几十(?:\s*来)?(?:\s*(?:个(?!月)|项|份|次))?|\bdozens?(?: of)?\b/), 20, 100],
  [rough(/(?:好)?几百(?:\s*(?:个(?!月)|项|份|次))?|\bhundreds(?: of)?\b/), 200, 1000],
  [rough(/(?:好)?几千(?:\s*(?:个(?!月)|项|份|次))?|\bthousands(?: of)?\b/), 2000, 10_000],
  [rough(/(?:好)?几万(?:\s*(?:个(?!月)|项|份|次))?/), 20_000, 100_000],
];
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
