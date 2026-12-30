// The numbers in what a model writes, held against where they can come from: sizes against sizes, shares
// against shares, counts against counts, rounded as they are written. What the program gave or worked out
// stands as it is; what was only estimated is marked as that; the rest gets a mark that nobody checked it
// (ui/markdown.js). The words themselves are not changed.

import { units } from "./i18n.js";
import { blocks, inlines } from "./markdown.js";

const UNITS = ["B", "KB", "MB", "GB", "TB"];
const SIZE = String.raw`[TGMK]i?B(?:s|ytes?)?(?![a-z])|[TGMK](?![a-z])|[兆吉](?:字节)?|[太千]字节|(?:tera|giga|mega|kilo)bytes?\b|gigs?\b|megs?\b`;
/** `5 万`, `3 million`: what the digits are times. */
const TIMES = String.raw`[十百千]?[万萬亿億]|百(?!分)|千(?!字节)|(?:thousand|million|billion)\b`;
const MORE = String.raw`多|来|來|余|餘|\+`;
/** (`exp12` has no number in it; `能腾出900GB` does: Chinese and Japanese are written without spaces) */
const NUMBER = new RegExp(
  String.raw`(?<![\p{Script=Latin}\p{N}_.])(?<digits>\d[\d,]*(?:\.\d+)?)(?:(?:\s*(?<first>${MORE}))?\s*(?<times>${TIMES}))?` +
    String.raw`(?:\s*(?<more>${MORE})(?:\s*个(?=\s*[TGMK]))?(?=\s*(?:${SIZE}|%|个|项|张|份|文件|files?\b|items?\b|folders?\b)))?` +
    String.raw`(?:(?:\s*|-)(?<unit>${SIZE}|%|倍|成|折|[x×](?![a-z0-9])))?`,
  "giu",
);
/** Units that are written out. */
const OUT = [/^[千k]/i, /^[兆m]/i, /^[吉g]/i, /^[太t]/i];
/** What a number without a unit counts, where a word after it says so; `12 万文件` does without one in between, while
 *  `2024 文件夹` is a folder's name. */
const COUNTED = /^\s*(?:个|项|张|份|files?\b|items?\b|folders?\b|directories\b)/i;
const COUNTED_BIG = /^\s*(?:文件|目录)/;

/** A text as numbers are looked for in it: `９００　ＧＢ` is `900 GB`, and what nobody sees is nothing. */
export const plainly = (text) => text.replace(/[^\x20-\x7e\u3400-\u9fff]/gu, (c) => (/\p{Default_Ignorable_Code_Point}/u.test(c) ? "" : c.normalize("NFKC")));
/** For each letter of `plainly(text)`, how far that goes in `text`: `[n]`, the end of its first `n` letters there. Once for
 *  a text, however many numbers are in it: a model that can't stop writes thousands. */
export function placesIn(text) {
  const out = [0];
  let i = 0;
  for (const c of text) {
    i += c.length;
    for (let n = plainly(c).length; n > 0; n--) out.push(i);
  }
  return out;
}

/** How much of what stands before a number is looked at. */
const BEFORE = 60;

/** Every number in a text: `{ said, at, value, half, kind }`, `at` in `plainly(text)`, `half` of the last place that is
 *  written, `kind` one of size, share, plain, other (times and tenths, which nothing here gives); `date`: a year, a
 *  month or a day of one; `label`: which one of several something is; `more`, `times`: how it is written. Which one in
 *  a row it is (`第2`) says nothing of how much. */
export function numbersOf(text) {
  const out = [];
  const all = plainly(text);
  for (const m of all.matchAll(NUMBER)) {
    const [before, after] = [all.slice(Math.max(0, m.index - BEFORE), m.index), all.slice(m.index + m[0].length)];
    // (`5k files` are 5000)
    const k = /^k$/i.test(m.groups.unit ?? "") && COUNTED.test(after);
    const { first, times = k ? "thousand" : undefined } = m.groups;
    const written = k ? undefined : m.groups.unit;
    if (!written && /第\s*$/.test(before)) continue;
    const digits = m.groups.digits.replace(/,+$/, "").replaceAll(",", "");
    const unit = /^(?:[兆吉太千]|[tgmk]$|[tgmk]i?b(?:s|ytes?)?$|tera|giga|mega|kilo|gigs?$|megs?$)/i.test(written ?? "") ? ["KB", "MB", "GB", "TB"][OUT.findIndex((re) => re.test(written))] : written?.toUpperCase();
    const one = units.base ** Math.max(0, UNITS.indexOf(unit));
    const more = !!(first || m.groups.more);
    const n = { said: m[0].trim(), at: m.index, ...sized(digits, one * timesOf(times), more), kind: UNITS.includes(unit) ? "size" : unit === "%" ? "share" : unit ? "other" : "plain", ...(more && { more }) };
    if (times) n.times = timesOf(times);
    else n.digits = digits;
    if (n.kind === "plain") {
      n.counts = COUNTED.test(after) || (!!times && COUNTED_BIG.test(after));
      if (!times && isDate(digits, after)) n.date = true;
    }
    const whole = joined(out.at(-1), n, one, all, after);
    if (whole) out[out.length - 1] = whole;
    else {
      if (n.kind === "plain" && !times && isLabel(digits, before, after)) n.label = true;
      out.push(n);
    }
  }
  return out;
}

/** `1 万 2 千`, `3 万 5000`, `2 千 5 百 GB` are one number, and `3 万 5` is 35000; null: these are two. */
function joined(head, n, one, all, after) {
  if (head?.kind !== "plain" || !head.times || head.more || n.date || !["plain", "size"].includes(n.kind) || all.slice(head.at + head.said.length, n.at).trim()) return null;
  const low = head.low ?? head.times;
  const short = low >= 1000 && /^[1-9]$/.test(n.digits ?? "") ? low / 10 : 1;
  if ((n.value / one) * short >= low) return null;
  const { digits, ...rest } = n;
  return { ...rest, said: all.slice(head.at, n.at + n.said.length), at: head.at, value: head.value * one + n.value * short, half: n.half * short, times: head.times, low: n.times ?? short, ...(n.kind === "plain" && { counts: n.counts || COUNTED_BIG.test(after) }) };
}

const POWERS = { 十: 10, 百: 100, 千: 1000, 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8, thousand: 1e3, million: 1e6, billion: 1e9 };
const timesOf = (said) => (!said ? 1 : (POWERS[said.toLowerCase()] ?? [...said].reduce((n, c) => n * POWERS[c], 1)));

/** What digits come to, and half of their last place; `more`: "900 多", "900+", up to the next one in the last place that says anything. */
function sized(digits, one, more) {
  const last = digits.includes(".") ? 10 ** -digits.split(".")[1].length : more ? 10 ** /0*$/.exec(digits)[0].length : 1;
  const half = 0.5 * last * one * (1 + 1e-9);
  return { value: Number(digits) * one + (more ? half : 0), half };
}
/** `方案2`, `图3`: which one it is, not how much. A small one right after a word, at the end of what is said of it: what goes
 *  on behind it may be what is counted (`12万文件`, `15文件`), and there is no list of all that. */
const isLabel = (digits, before, after) => /^\d\d?$/.test(digits) && Number(digits) <= 20 && /[\u3400-\u9fff]$/.test(before) && /^(?:$|的|\s*[^\p{L}\p{N}\s%])/u.test(after);
const isDate = (digits, after) => (/^(?:19|20)\d\d$/.test(digits) && /^\s*年/.test(after)) || (/^\d\d?$/.test(digits) && ((digits >= 1 && digits <= 12 && /^\s*月/.test(after)) || (digits >= 1 && digits <= 31 && /^\s*[日号]/.test(after))));

/** Whether one of `list` is meant: numbers, or `{ value, half }` where they are rounded themselves. Rounded as it is
 *  written, but not so roughly that it says something else: 537 GB are no `1 TB`, 5100 files no `1 万`. (`10 多 GB` says
 *  itself that it is anything up to 20.) */
const OFF = 0.15;
export const near = (list, n) => list.some((x) => {
  const value = x.value ?? x;
  const off = Math.abs(value - n.value);
  return off <= n.half + (x.half ?? 0) && (n.more || (n.kind !== "size" && !n.times) || off <= OFF * Math.max(value, n.value));
});

const none = () => ({ size: [], share: [], plain: [] });

/** Fields whose text is a number of the program's. A name or a path is somebody's words: a file called
 *  `99 GB.txt` makes nothing 99 GB large. */
const MEASURED = /(?:_text|size|size_on_disk|alloc|free|freeable|total|used|part|part_of_scan|average_file|listed|^stands_out)$/;
function measured(v, key, take, given) {
  if (typeof v === "number") {
    if (key.endsWith("_percent")) given.share.push(v);
    else if (Number.isFinite(v)) given.plain.push(v), Number.isInteger(v) && v >= 2 ** 20 && given.size.push(v);
  } else if (typeof v === "string") {
    // (in what stands out, names are in quotes: traits.js)
    if (MEASURED.test(key)) take(v.replace(/'[^']*'/g, ""));
  } else if (Array.isArray(v)) for (const x of v) measured(x, key, take, given);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) measured(x, k, take, given);
}

/** Everything a conversation has for a number to come from: `{ given, guessed, maybe, limits }`, each `{ size, share,
 *  plain }`: the program's; estimates; sums in which something may be there twice; and what the model asked
 *  for in a filter, which is a limit and no finding. */
export function sourcesOf(messages) {
  const [given, guessed, maybe, limits] = [none(), none(), none(), none()];
  const take = (text, to = given) => {
    for (const n of numbersOf(text)) if (n.kind !== "other") to[n.kind].push({ value: n.value, half: n.value && n.half });
  };
  for (const m of messages) {
    // (a number the user said themselves is theirs)
    if (m.role === "user") {
      take(m.text);
      // (and what they pointed at is as SpaceKnife measured it)
      for (const q of m.quotes?.items ?? []) {
        if (Number.isFinite(q.bytes)) given.size.push(q.bytes);
        for (const n of [q.files, q.count]) if (Number.isFinite(n)) given.plain.push(n);
      }
    }
    if (m.role !== "tool") continue;
    for (const c of m.calc ?? []) {
      // (`3 times` is no number of files)
      const kind = c.share ? "share" : c.unit?.b === 1 ? "size" : c.unit?.n === 1 ? "plain" : null;
      if (kind) (c.own ? guessed : c.maybe ? maybe : given)[kind].push(c.share ? c.value * 100 : c.value);
    }
    for (const p of (m.chart ?? m.looked)?.panels ?? []) {
      const kind = p.measure === "files" ? "plain" : "size";
      for (const r of p.rows ?? []) {
        (r.maybe ? maybe : r.est ? guessed : given)[kind].push(Math.abs(r.value), ...(r.cells ?? []));
        if (p.total > 0 && !r.est) given.share.push((100 * Math.abs(r.value)) / p.total);
      }
      for (const x of [p.total, p.rest?.value, p.free?.value, p.undrawn]) if (Number.isFinite(x)) given[kind].push(x), p.total > 0 && given.share.push((100 * x) / p.total);
      if (p.mark === "capacity" && p.free) given.size.push(p.free.value + p.rows.filter((r) => r.away).reduce((n, r) => n + r.value, 0), p.total - p.free.value);
    }
    for (const r of m.chart?.rows ?? []) {
      given.size.push(Math.abs(r.value ?? 0));
      if (m.chart.total > 0) given.share.push((100 * Math.abs(r.value ?? 0)) / m.chart.total);
    }
    // (what a chart or a formula gave stands above, estimates by themselves)
    if (m.ok && !m.calc && !m.chart && !m.looked) {
      try {
        const v = JSON.parse(m.text);
        measured(v, "", take, given);
        if (typeof v?.query === "string") take(v.query, limits);
      } catch {} // (cut short in the middle: then nothing of it counts)
    }
  }
  return { given, guessed, maybe, limits };
}

const ALONE = new RegExp(String.raw`^\s*[≈~約约]?\s*\d[\d,]*(?:\.\d+)?\s*(?:${TIMES})?\s*(?:${MORE})?\s*(?:${SIZE}|%)?\s*$`, "iu");
/** The words of a line (inlines, core/markdown.js) one after the other, for `**900** GB` is one number: `{ text, parts:
 *  [{ x, at, end }] }`, the inlines with text in them and where in `text` it stands. What is a path or code is none of it:
 *  nothing goes on across that (in code only what is nothing but a number, and no folder's name: `resolve`). */
export function lineOf(list, resolve = () => null) {
  const parts = [];
  let text = "";
  const add = (kids) => {
    for (const x of kids) {
      if (x.type === "text" || (x.type === "code" && ALONE.test(x.text) && !resolve(x.text))) {
        const at = text.length;
        text += plainly(x.text);
        parts.push({ x, at, end: text.length });
        continue;
      }
      if (x.kids) add(x.kids);
      // (a link's address is shown behind it)
      if (!x.kids || x.type === "link") text += "\0";
    }
  };
  add(list);
  return { text, parts };
}

/** The lines of an answer's Markdown, without code. */
function* linesOf(answer, { at, resolve }) {
  function* block(b) {
    if (b.type === "code") return;
    if (b.type === "list") for (const i of b.items) for (const x of i.blocks) yield* block(x);
    else if (b.type === "table") for (const x of [...b.head, ...b.rows.flat()]) yield lineOf(inlines(x, at), resolve);
    else if (b.type === "quote") for (const x of b.blocks) yield* block(x);
    else if (b.text !== undefined) yield lineOf(inlines(b.text, at), resolve);
  }
  for (const b of blocks(answer)) yield* block(b);
}

/** `files larger than 1 GB`: a limit that was asked for, when it says which things are meant; "junk is over 900 GB" says
 *  how much there is. What could be freed is never one. */
const LIMIT = [/(?:超过|大于|小于|不到|至少|不足|高于|低于|over|under|above|below|than|at least|[<>≥≤])\s*$/i, /^\s*(?:以上|以下|or more|or less|and up)/i];
const MEANT = /^\s*(?:以上|以下|or more|or less|and up)?\s*(?:的|个?文件|files?\b|items?\b|folders?\b)/i;
/** `files over 1 GB`: the same with the things first. */
const FIRST = /\b(?:files?|items?|folders?)\s+(?:over|under|above|below|larger than|smaller than)\s*$/i;
const bounds = (before, after) => FIRST.test(before) || (MEANT.test(after) && (LIMIT[0].test(before) || LIMIT[1].test(after)));
/** For the numbers of a line, one after the other: whether the sentence it stands in, or any of the text that is written
 *  like it, says that something is freed. */
function freeing({ text, parts }) {
  const ends = [-1, ...[...text.matchAll(/[。！？!?；;\0\n]/g)].map((m) => m.index), text.length];
  const said = new Map();
  let [i, k] = [0, 0];
  return (n) => {
    const end = n.at + n.said.length;
    while (parts[i].end <= n.at) i++;
    let last = i;
    while (parts[last + 1]?.at < end) last++;
    while (ends[k + 1] < n.at) k++;
    let to = k + 1;
    while (ends[to] < end) to++;
    const [a, b] = [Math.min(ends[k] + 1, parts[i].at), Math.max(ends[to], parts[last].end)];
    const key = `${a} ${b}`;
    if (!said.has(key)) said.set(key, FREES.test(text.slice(a, b)));
    return said.get(key);
  };
}
const FREES = /腾|省|释放|清[掉理出]|删|\b(?:free|save|reclaim|clean|delete)/i;

/** The numbers in an answer that need a mark: `{ said: "est" | "maybe" | "unknown" }`; counts only where they are
 *  too many to have been counted at a glance. What was estimated stays that, also where something of the
 *  program's happens to be as large. */
export function doubtful(answer, { given, guessed, maybe = none(), limits = none() }, { at, resolve } = {}) {
  const out = {};
  for (const line of linesOf(answer, { at, resolve })) {
    const { text } = line;
    const frees = freeing(line);
    for (const n of numbersOf(text)) {
      if (n.kind === "other" || (n.kind === "plain" && !(n.counts && n.value > 20)) || n.value === 0) continue;
      if (near(guessed[n.kind], n)) out[n.said] = "est";
      else if (near(maybe[n.kind], n)) out[n.said] = "maybe";
      else if (near(given[n.kind], n) || (n.kind === "share" && n.value === 100)) continue;
      else if (near(limits[n.kind], n) && !frees(n) && bounds(text.slice(Math.max(0, n.at - BEFORE), n.at), text.slice(n.at + n.said.length))) continue;
      else out[n.said] = "unknown";
    }
  }
  return out;
}
