// The numbers in what a model writes, held against where they can come from: sizes against sizes, shares
// against shares, counts against counts, rounded as they are written. What the program gave or worked out
// stands as it is; what was only estimated is marked as that; the rest gets a mark that nobody checked it
// (ui/markdown.js). The words themselves are not changed.

import { blocks, inlines } from "./markdown.js";

export const UNITS = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
const NUMBER = /(?<![\p{L}\p{N}_.])(\d[\d,]*(?:\.\d+)?)\s*([TGMK]i?B(?![a-z])|[TGMK](?![a-z])|%|倍|成|折|[x×](?![a-z0-9]))?/giu;
/** What a number without a unit counts, where a word after it says so. */
const COUNTED = /^\s*(?:个|项|张|份|files?\b|items?\b|folders?\b|directories\b)/i;

/** Every number in a text: `{ said, at, value, half, kind }`, `half` of the last place that is written, `kind`
 *  one of size, share, plain, other (times and tenths, which nothing here gives). */
export function numbersOf(text) {
  const out = [];
  for (const m of text.normalize("NFKC").matchAll(NUMBER)) {
    const digits = m[1].replace(/,+$/, "").replaceAll(",", "");
    const unit = m[2]?.toUpperCase().replace("IB", "B").replace(/^([TGMK])$/, "$1B");
    const one = UNITS[unit] ?? 1;
    const kind = UNITS[unit] ? "size" : unit === "%" ? "share" : unit ? "other" : "plain";
    out.push({ said: m[0].trim(), at: m.index, value: Number(digits) * one, half: 0.5 * 10 ** -(digits.split(".")[1]?.length ?? 0) * one * (1 + 1e-9), kind, digits, counts: kind === "plain" && COUNTED.test(text.normalize("NFKC").slice(m.index + m[0].length)) });
  }
  return out;
}

/** Whether one of `list` is meant: numbers, or `{ value, half }` where they are rounded themselves. Rounded as it is
 *  written, but not so roughly that it says something else: 537 GB are no `1 TB`. */
const OFF = 0.15;
export const near = (list, n) => list.some((x) => {
  const value = x.value ?? x;
  const off = Math.abs(value - n.value);
  return off <= n.half + (x.half ?? 0) && (n.kind !== "size" || off <= OFF * Math.max(value, n.value));
});

const none = () => ({ size: [], share: [], plain: [] });

/** Fields whose text is a number of the program's. A name or a path is somebody's words: a file called
 *  `99 GB.txt` makes nothing 99 GB large. */
const MEASURED = /(?:_text|size|size_on_disk|alloc|free|freeable|total|used|part|part_of_scan|average_file|listed|what)$/;
function measured(v, key, take, given) {
  if (typeof v === "number") {
    if (Number.isFinite(v)) given.plain.push(v), Number.isInteger(v) && v >= 2 ** 20 && given.size.push(v);
  } else if (typeof v === "string") {
    // (in what stands out, names are in quotes: traits.js)
    if (key === "what" ? /\d/.test(v) : MEASURED.test(key)) take(v.replace(/'[^']*'/g, ""));
  } else if (Array.isArray(v)) for (const x of v) measured(x, key, take, given);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) measured(x, k === "what" && !("panel" in v || "panels" in v) ? "name" : k, take, given);
}

/** Everything a conversation has for a number to come from: `{ given, guessed }`, each `{ size, share, plain }`. */
export function sourcesOf(messages) {
  const [given, guessed] = [none(), none()];
  const take = (text, to = given) => {
    for (const n of numbersOf(text)) if (n.kind !== "other") to[n.kind].push({ value: n.value, half: n.value && n.half });
  };
  for (const m of messages) {
    // (a number the user said themselves is theirs)
    if (m.role === "user") take(m.text);
    if (m.role !== "tool") continue;
    for (const c of m.calc ?? []) {
      const kind = c.share ? "share" : c.unit?.b === 1 ? "size" : "plain";
      (c.own ? guessed : given)[kind].push(c.share ? c.value * 100 : c.value);
    }
    for (const p of m.chart?.panels ?? []) {
      const kind = p.measure === "files" ? "plain" : "size";
      for (const r of p.rows ?? []) {
        (r.est ? guessed : given)[kind].push(Math.abs(r.value), ...(r.cells ?? []));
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
    if (m.ok && !m.calc && !m.chart) {
      try {
        measured(JSON.parse(m.text), "", take, given);
      } catch {} // (cut short in the middle: then nothing of it counts)
    }
  }
  return { given, guessed };
}

/** The texts of an answer's Markdown, without code and paths. */
function* textsOf(answer, at) {
  function* line(list) {
    for (const x of list) {
      if (x.type === "text") yield x.text;
      else if (x.kids) yield* line(x.kids);
    }
  }
  function* block(b) {
    if (b.type === "code") return;
    if (b.type === "list") for (const i of b.items) for (const x of i.blocks) yield* block(x);
    else if (b.type === "table") for (const x of [...b.head, ...b.rows.flat()]) yield* line(inlines(x, at));
    else if (b.type === "quote") for (const x of b.blocks) yield* block(x);
    else if (b.text !== undefined) yield* line(inlines(b.text, at));
  }
  for (const b of blocks(answer)) yield* block(b);
}

/** The numbers in an answer that need a mark: `{ said: "est" | "unknown" }`; counts only where they are too
 *  many to have been counted at a glance. */
export function doubtful(answer, { given, guessed }, at = () => null) {
  const out = {};
  for (const text of textsOf(answer, at)) {
    for (const n of numbersOf(text)) {
      if (n.kind === "other" || (n.kind === "plain" && !(n.counts && n.value > 20)) || n.value === 0) continue;
      if (near(given[n.kind], n) || (n.kind === "share" && n.value === 100)) continue;
      out[n.said] = near(guessed[n.kind], n) ? "est" : "unknown";
    }
  }
  return out;
}
